"""One isolated, request-scoped EEG workflow per execution."""
import base64
import csv
import io
import json
import re
import tempfile
from graphlib import TopologicalSorter
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from flask import Flask, abort, jsonify, request
from scipy.io import loadmat
from werkzeug.exceptions import HTTPException

import functions as eeg

app = Flask(__name__, static_folder="static", static_url_path="")
app.config["MAX_CONTENT_LENGTH"] = 128 * 1024**2
schema = json.loads(Path("static/defaults.json").read_text())


@app.get("/")
def home():
    return app.send_static_file("index.html")


def save_inputs(key, folder):
    recordings = []
    for upload in request.files.getlist(key):
        name = upload.filename or ""
        if not name or Path(name).name != name or re.search(r'[\\/:\x00]', name):
            raise ValueError("Invalid recording filename")
        path = folder / name
        if path.exists():
            raise ValueError("Duplicate filename")
        upload.save(path)
        recordings.append(path)
    return recordings


def load_recording(node, files):
    ext = "." + node.name.split()[-1].lower()
    primary = [f for f in files if f.suffix.lower() == ext]
    if len(primary) != 1:
        raise ValueError("Choose one " + ext + " recording for this loader")
    path = primary[0]
    if ext == ".set":
        # Check EEGLAB's external sample reference before handing it to MNE.
        mat = loadmat(path, simplify_cells=True)
        data = mat.get("EEG", mat).get("data")
        if isinstance(data, str):
            if data not in {f.name for f in files if f.suffix.lower() == ".fdt"}:
                raise ValueError("Select the matching .fdt sidecar with the .set file")
        elif not isinstance(data, np.ndarray) or data.dtype.kind not in 'fiu':
            raise ValueError("Expected continuous numeric EEGLAB data or an uploaded FDT")
    if ext == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream)
            names = [c for c in reader.fieldnames or [] if c.lower() not in ("time","timestamp","time_s")]
            samples = np.array([[float(row[c]) for c in names] for row in reader])
        if not np.isfinite(samples).all():
            raise ValueError("CSV contains non-finite samples")
        scale = 1 if node.params["unit"] == "V" else 1e-6
        node.raw = eeg.create_eeg_raw(samples.T * scale, names, node.params["sfreq"])
    else:
        node.params["filename"] = str(path)
        eeg.process_node(node)


    node.original_channels = list(node.raw.ch_names)
    renamed = node.params.get("channel_names", [])
    if renamed:
        if not isinstance(renamed, list) or len(renamed) != len(node.raw.ch_names):
            raise ValueError("Supply one new name for each channel.")
        renamed = [str(name).strip() for name in renamed]
        if any(not name for name in renamed) or len(set(renamed)) != len(renamed):
            raise ValueError("Channel names must be nonempty and unique.")
        node.raw.rename_channels(dict(zip(node.raw.ch_names, renamed)))
    node.recording_name = str(node.params.get("recording_name") or path.name).strip()


def scalp_positions(raw, names):
    import mne
    standard = mne.channels.make_standard_montage("standard_1020").get_positions()["ch_pos"]
    lookup = {name.upper(): xyz for name, xyz in standard.items()}
    actual = {name: ch["loc"][:3] for name, ch in zip(raw.ch_names, raw.info["chs"])}
    points = []
    for name in names:
        if name is None:
            points.append(None)
            continue
        xyz = actual.get(name)
        if xyz is None or not np.isfinite(xyz).all() or np.linalg.norm(xyz) < 1e-8:
            xyz = lookup.get(name.strip().rstrip(".").upper())
        if xyz is None:
            points.append(None)
            continue
        x, y, z = xyz
        radius = np.linalg.norm(xyz)
        angle = np.arccos(np.clip(z / radius, -1, 1))
        azimuth = np.arctan2(y, x)
        distance = angle / (np.pi / 2)
        points.append([float(distance * np.cos(azimuth)), float(distance * np.sin(azimuth))])
    return points


def describe(node):
    result = {"recording_name": getattr(node, "recording_name", "")}
    if hasattr(node, "epoch_report"):
        result["epoch_report"] = node.epoch_report
    if node.raw is not None:
        raw = node.raw
        # Encode channel rows separately so the viewer decodes only visible channels.
        result["signal"] = {
            "channels": list(raw.ch_names), "samples": int(raw.n_times),
            "sfreq": float(raw.info["sfreq"]), "bads": list(raw.info["bads"]),
            "rows": [base64.b64encode(np.asarray(row, dtype="<f4").tobytes()).decode("ascii")
                     for row in raw._data],
        }
    if node.features:
        raw = eeg.get_upstream_raw(node)
        labels = list(node.features["features"])
        matches = []
        for label in labels:
            matches.append(next((ch for ch in sorted(raw.ch_names, key=len, reverse=True)
                                 if label.endswith("_" + ch)), None))
        # Pair and global statistics have no single electrode location.
        if node.name in ("Bandpower Asymmetry", "Band Cordance"):
            matches = [None] * len(labels)
        result["positions"] = scalp_positions(raw, matches)
        result["features"] = {k: np.where(np.isfinite(v), v, None).tolist() for k,v in node.features["features"].items()}
        result["times"] = node.features["times"].tolist()
    if node.ica is not None:
        result["ica_positions"] = scalp_positions(node.raw, node.ica.ch_names)
        result["ica_maps"] = node.ica.get_components().T.tolist()
        result["components"] = [{"index":i,"label":str(label),"probabilities":p.tolist(),
                                 "remove":i in node.ica_exclude}
            for i,(label,p) in enumerate(zip(node.ica_labels,node.ica_probabilities))]
    if node.name == "Correlation":
        result["correlation"] = node.correlation_result
    return result


@app.post("/api/streams")
def streams():
    with tempfile.TemporaryDirectory() as tmp:
        files = save_inputs("file", Path(tmp))
        if len(files) != 1 or files[0].suffix.lower() != ".xdf":
            abort(400, "Select one XDF file")
        return jsonify(eeg.get_xdf_streams(str(files[0]))[1])


@app.post("/api/channels")
def recording_channels():
    name = request.form.get("name", "")
    if name not in schema or not name.startswith("Load "):
        abort(400, "Choose a recording loader.")
    supplied = json.loads(request.form.get("params", "{}"))
    params = {k: supplied.get(k, v) for k, v in schema[name].items() if k != "filename"}
    node = SimpleNamespace(name=name, params=params, raw=None, features=None, ica=None)
    with tempfile.TemporaryDirectory() as tmp:
        load_recording(node, save_inputs("file", Path(tmp)))
        return jsonify(channels=node.raw.ch_names, original_channels=node.original_channels, recording_name=node.recording_name)


@app.post("/api/run")
def execute():
    graph = json.loads(request.form["graph"])
    items = graph["nodes"]
    if not 0 < len(items) <= 100:
        abort(400, "Choose a workflow with 1–100 nodes")
    nodes = {}
    parents = {}
    for item in items:
        key, name = item["id"], item["name"]
        if not re.fullmatch(r'n[0-9]+', key) or key in nodes or name not in schema:
            abort(400, "Invalid workflow node")
        params = {k:item.get("params",{}).get(k,v) for k,v in schema[name].items() if k != "filename"}
        if name == "ICA":
            params["exclude"] = item.get("params",{}).get("exclude")
        nodes[key] = SimpleNamespace(name=name,params=params,raw=None,features=None,ica=None)
        parents[key] = []
    for edge in graph["edges"]:
        source, target = edge["from"], edge["to"]
        if source not in nodes or target not in nodes or source in parents[target]:
            abort(400, "Invalid connection")
        parents[target].append(source)
    results = {}
    downloads = []
    with tempfile.TemporaryDirectory() as tmp:
        for key in TopologicalSorter(parents).static_order():
            node = nodes[key]
            node.in_nodes = [nodes[i] for i in parents[key]]
            node.in_node = next(iter(node.in_nodes), None)
            folder = Path(tmp, key)
            folder.mkdir()
            try:
                if node.name.startswith("Load "):
                    if node.in_nodes:
                        raise ValueError("A loader cannot accept an incoming connection")
                    load_recording(node, save_inputs(key, folder))
                else:
                    node.recording_name = "; ".join(dict.fromkeys(getattr(source, "recording_name", "") for source in node.in_nodes if getattr(source, "recording_name", "")))
                    count = len(node.in_nodes)
                    if (node.name == "Correlation" and count != (1 if node.params.get("mode") == "Inter-channel" else 2) or
                        node.name in ("Export Table", "View Signal", "View Features", "View ICA", "View Epoch Labels") and count < 1 or
                        node.name not in ("Correlation","Export Table","View Signal","View Features","View ICA","View Epoch Labels") and count != 1):
                        raise ValueError("Check the number of incoming connections")
                    if node.name in ("Export Table","Save SET"):
                        export_name = node.params.get("export_name") or node.recording_name or "features"
                        stem = Path(str(export_name)).stem
                        stem = re.sub(r'[^\w .-]', '_', stem).strip(" .")[:120] or "features"
                        out = folder / (stem + ".csv" if node.name == "Export Table" else "processed.set")
                        node.params["filename"] = str(out)
                    if node.name.startswith("View "):
                        if node.name == "View Signal" and any(source.raw is None for source in node.in_nodes):
                            raise ValueError("View Signal inputs must be signal-producing nodes.")
                        if node.name == "View Features" and any(not source.features for source in node.in_nodes):
                            raise ValueError("View Features inputs must be feature-producing nodes.")
                        if node.name == "View ICA" and (count != 1 or node.in_nodes[0].ica is None):
                            raise ValueError("Connect one ICA node to View ICA.")
                        if node.name == "View Epoch Labels" and (count != 1 or not hasattr(node.in_nodes[0], "epoch_report")):
                            raise ValueError("Connect one Bad Epoch Labelling node.")
                        results[key] = {"view_inputs": parents[key], "view_kind": node.name}
                        continue
                    eeg.process_node(node)
                    if node.name == "ICA" and node.params["exclude"] is not None:
                        indices = node.params["exclude"]
                        if any(type(i) is not int or not 0 <= i < node.ica.n_components_ for i in indices):
                            raise ValueError("Invalid ICA exclusion index")
                        node.ica_exclude = indices
                    if node.name in ("Export Table","Save SET"):
                        for file in folder.iterdir():
                            downloads.append({"name":file.name,"data":base64.b64encode(file.read_bytes()).decode()})
                results[key] = describe(node)
            except Exception as exc:
                return jsonify(error=f"{node.name} ({key}): {exc}"), 422
    return jsonify(results=results, downloads=downloads)


@app.errorhandler(Exception)
def failure(exc):
    return jsonify(error=str(exc)), exc.code if isinstance(exc, HTTPException) else 400
