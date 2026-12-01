function recordingName(node,seen=new Set()){
  if(!node||seen.has(node.id))return '';
  seen.add(node.id);
  if(node.name.startsWith('Load '))return node.params.recording_name||recordings.get(node.id)?.[0]?.name||node.output?.recording_name||'';
  const names=edges.filter(e=>e.to===node.id).map(e=>recordingName(nodes.find(n=>n.id===e.from),seen)).filter(Boolean);
  return [...new Set(names)].join('; ');
}
const visualizationNames = new Set(['View Signal','View Features','View ICA','View Epoch Labels','Correlation']);
const openViews = new Map();
let dashboard, viewGrid, viewTabs;

function upstreamChannels(node, seen=new Set()) {
  if (!node || seen.has(node.id)) return [];
  seen.add(node.id);
  if (node.name === 'Channel Selector' && Array.isArray(node.params.channels) && node.params.channels.length) return node.params.channels;
  if(node.name.startsWith('Load ') && node.params.channel_names?.length)return node.params.channel_names;
  if (node.output?.signal) return node.output.signal.channels;
  if (node.availableChannels) return node.availableChannels;
  const edge=edges.find(e=>e.to===node.id);
  return upstreamChannels(nodes.find(n=>n.id===edge?.from),seen);
}
async function readLoaderChannels(node) {
  const files=recordings.get(node.id)||[];
  if (!files.length) return;
  const data=new FormData();
  data.append('name',node.name);data.append('params',JSON.stringify(node.params));
  files.forEach(file=>data.append('file',file));
  const response=await fetch('/api/channels',{method:'POST',body:data});
  const result=await response.json();
  if(!response.ok)throw Error(result.error);
  node.availableChannels=result.channels;
  node.originalChannels=result.original_channels;
}
function channelControl(node,key,field) {
  const edge=edges.find(e=>e.to===node.id);
  const names=upstreamChannels(nodes.find(n=>n.id===edge?.from));
  const multiple=key==='channels';
  const value=node.params[key]??(multiple?[]:'');
  const available=[...new Set([...names,...(Array.isArray(value)?value:value?[value]:[])])];
  if(!multiple){
    const select=element('select',undefined,field);
    element('option','Select a channel',select).value='';
    available.forEach(name=>element('option',name,select).value=name);
    select.value=value;
    select.onchange=()=>{node.params[key]=select.value;};
  }else{
    const details=element('details',undefined,field);
    const summary=element('summary',undefined,details);summary.style.cursor='pointer';
    const picked=new Set(Array.isArray(value)?value:[]);
    const update=()=>summary.textContent=picked.size?picked.size+' channel(s) selected':'Select channels';
    update();
    const list=element('div',undefined,details);list.style.cssText='max-height:200px;overflow:auto';
    available.forEach(name=>{
      const label=element('label',undefined,list);label.style.cssText='display:flex;align-items:center;gap:8px';
      const check=element('input',undefined,label);check.type='checkbox';check.checked=picked.has(name);check.style.cssText='width:16px;height:16px';
      label.append(name);check.onchange=()=>{check.checked?picked.add(name):picked.delete(name);node.params[key]=[...picked];update();};
    });
  }
  if(!names.length)element('small','Choose a file on the upstream loader, then read its channels or run it.',field);
}
function layoutVisualizations(){
  if(!viewGrid)return;
  const count=[...openViews.values()].filter(view=>view.card.style.display!=='none').length;
  const columns=count>1&&viewGrid.clientWidth>=900?2:1;
  viewGrid.style.gridTemplateColumns='repeat('+columns+',minmax(0,1fr))';
  viewGrid.style.gridTemplateRows='repeat('+Math.max(1,Math.ceil(count/columns))+',minmax(0,1fr))';
}
function ensureDashboard() {
  if(dashboard)return;
  dashboard=element('div',undefined,document.body);
  dashboard.style.cssText='position:fixed;inset:0;background:#20252c;z-index:30;display:none;flex-direction:column;color:#edf0f3;padding:12px;gap:12px';
  const header=element('div',undefined,dashboard);header.style.cssText='display:flex;align-items:center;gap:10px;flex-wrap:wrap';
  element('strong','Visualizations',header);
  button('Tile all',header,()=>{for(const view of openViews.values())view.card.style.display='flex';layoutVisualizations();});
  button('Back to canvas',header,()=>dashboard.style.display='none');
  viewTabs=element('div',undefined,header);viewTabs.style.cssText='display:flex;gap:7px;flex-wrap:wrap';
  viewGrid=element('div',undefined,dashboard);
  window.addEventListener('resize',layoutVisualizations);
  viewGrid.style.cssText='flex:1;min-height:0;overflow:auto;display:grid;gap:12px;grid-template-columns:1fr';
}
function clearVisualizations(){
  for(const view of openViews.values()){view.observer?.disconnect();view.card.remove();view.tab.remove();}
  openViews.clear();if(dashboard)dashboard.style.display='none';
}
function openVisualization(node) {
  if(!node?.output)return toast('Run this visualization widget first.');
  ensureDashboard();dashboard.style.display='flex';
  const existing=openViews.get(node.id);
  if(existing){existing.card.style.display='flex';layoutVisualizations();return;}
  const card=element('section',undefined,viewGrid);
  card.style.cssText='display:flex;flex-direction:column;min-width:0;min-height:0;background:#2b3037;border:1px solid #505863;border-radius:10px;overflow:hidden';
  const heading=element('div',undefined,card);heading.style.cssText='display:flex;justify-content:space-between;align-items:center;padding:10px;background:#303943;flex-shrink:0';
  element('strong',node.name+' · '+node.id,heading);
  const actions=element('div',undefined,heading);actions.style.cssText='display:flex;gap:6px';
  const tab=button(node.name+' · '+node.id,viewTabs,()=>{for(const [id,view] of openViews)view.card.style.display=id===node.id?'flex':'none';layoutVisualizations();});
  button('Close',actions,()=>{openViews.get(node.id)?.observer?.disconnect();card.remove();tab.remove();openViews.delete(node.id);layoutVisualizations();if(!openViews.size)dashboard.style.display='none';});
  const content=element('div',undefined,card);content.style.cssText='flex:1;min-height:0;overflow:auto;padding:12px';
  const entry={card,tab};openViews.set(node.id,entry);layoutVisualizations();
  const sources=(node.output.view_inputs||[]).map(id=>nodes.find(n=>n.id===id)).filter(Boolean);
  if(node.name==='View Signal')showSignalComparison(node,content);
  else if(node.name==='View Features')featureDashboard(sources,content);
  else if(node.name==='View ICA')icaResults(sources[0],content);
  else if(node.name==='Correlation')correlationHeatmap(node.output.correlation,content);
  else if(node.name==='View Epoch Labels')epochLabels(sources[0]?.output?.epoch_report,content);
}
function correlationHeatmap(result,parent){
  if(!result)return;
  element('p',result.mode+' · Pearson r · −1 red / 0 white / +1 blue · — means undefined',parent);
  const table=element('table',undefined,parent);table.style.cssText='border-collapse:separate;border-spacing:3px;font-size:12px';
  const head=element('tr',undefined,element('thead',undefined,table));
  element('th','Channel / feature',head);
  result.columns.forEach(name=>{const th=element('th',name,head);th.style.cssText='padding:8px;max-width:180px;overflow-wrap:anywhere';});
  const body=element('tbody',undefined,table);
  result.rows.forEach((name,i)=>{
    const row=element('tr',undefined,body),th=element('th',name,row);th.style.cssText='text-align:left;padding:8px;white-space:nowrap';
    result.values[i].forEach(value=>{
      const cell=element('td',value===null?'—':value.toFixed(2),row);
      const t=Math.abs(value||0),color=value<0?[208,62,65]:[49,103,191];
      const rgb=color.map(v=>Math.round(247+(v-247)*t));
      cell.style.cssText='text-align:center;min-width:58px;padding:15px 10px;border-radius:4px;background:rgb('+rgb.join(',')+');color:'+(t>.65?'white':'#172634');
    });
  });
}
function epochLabels(report,parent){
  if(!report){element('p','No epoch labels available.',parent);return;}
  element('p',report.bad_count+' of '+report.total+' windows flagged.',parent);
  const table=element('table',undefined,parent);table.className='preview-table';
  const head=element('tr',undefined,element('thead',undefined,table));
  ['Window','Start (s)','Stop (s)','Status','Channels / SD (µV) / Reason'].forEach(t=>element('th',t,head));
  const body=element('tbody',undefined,table);
  report.epochs.forEach(e=>{
    const row=element('tr',undefined,body);
    [e.index,e.start.toFixed(3),e.stop.toFixed(3),e.bad?'BAD':'Good',e.channels.map(c=>c.channel+' / '+c.std_uv.toFixed(2)+' / '+c.reasons.join(', ')).join('; ')].forEach(t=>element('td',t,row));
  });
  button('Download labels',parent,()=>saveFile('epoch-labels.json',new Blob([JSON.stringify(report,null,2)])));
}
function featureDashboard(sources,parent){
  const controls=element('div',undefined,parent);controls.style.cssText='display:flex;gap:10px;flex-wrap:wrap';
  const sourceSelect=element('select',undefined,controls);
  sources.forEach((source,i)=>element('option',source.name+' ('+source.id+')',sourceSelect).value=i);
  const channelSelect=element('select',undefined,controls);
  const viewSelect=element('select',undefined,controls);
  ['Temporal + distribution','Channel averages','Scalp map'].forEach(t=>element('option',t,viewSelect));
  const duration=element('input',undefined,controls);duration.type='number';duration.min='.01';duration.value=5;duration.step='any';duration.title='Display window (seconds)';duration.setAttribute('aria-label','Display window (seconds)');duration.style.width='85px';
  const panLabel=element('label','Time ',parent),pan=element('input',undefined,panLabel);pan.type='range';pan.min=0;pan.step='any';pan.value=0;pan.style.width='70%';
  const content=element('div',undefined,parent);
  function plot(title,values,times,start,end,histogram=false){
    element('h3',title,content);
    const canvas=element('canvas',undefined,content);canvas.width=800;canvas.height=240;canvas.style.cssText='width:100%;height:auto;display:block';
    const c=canvas.getContext('2d'),finite=values.filter(Number.isFinite);
    if(!finite.length){element('p','No finite values.',content);return;}
    let lo=Infinity,hi=-Infinity;finite.forEach(v=>{lo=Math.min(lo,v);hi=Math.max(hi,v);});
    if(lo===hi){lo-=.5;hi+=.5;}
    c.fillStyle='#bdcad8';c.font='12px Arial';c.fillText(lo.toPrecision(3),5,210);c.fillText(hi.toPrecision(3),5,25);
    if(histogram){
      const bins=Array(32).fill(0);
      finite.forEach(v=>bins[Math.min(31,Math.floor((v-lo)/(hi-lo)*32))]++);
      const peak=Math.max(...bins);c.fillStyle='#8bbdf0';
      bins.forEach((n,i)=>c.fillRect(70+i*21,210-175*n/peak,19,175*n/peak));
      c.fillStyle='#bdcad8';c.fillText('Value: '+lo.toPrecision(3)+' to '+hi.toPrecision(3)+' · max bin count '+peak,70,232);
      return;
    }
    c.strokeStyle='#74d8af';c.fillStyle='#74d8af';c.beginPath();let connected=false;
    values.forEach((v,i)=>{
      if(times[i]<start||times[i]>end||!Number.isFinite(v)){connected=false;return;}
      const x=70+670*(times[i]-start)/(end-start),y=210-175*(v-lo)/(hi-lo);
      if(connected)c.lineTo(x,y);else c.moveTo(x,y);
      c.fillRect(x-2,y-2,4,4);connected=true;
    });c.stroke();
    c.fillStyle='#bdcad8';c.fillText(start.toFixed(2)+' s',70,232);c.fillText(end.toFixed(2)+' s',695,232);
  }
  function draw(){
    content.replaceChildren();
    const result=sources[Number(sourceSelect.value)]?.output;
    if(!result?.features)return;
    const names=Object.keys(result.features),selected=channelSelect.value,values=result.features[selected]||[],times=result.times;
    const span=duration.valueAsNumber;
    if(!(Number.isFinite(span)&&span>0)){element('p','Enter a positive window duration.',content);return;}
    pan.max=Math.max(0,(times.at(-1)||0)-span);pan.disabled=Number(pan.max)===0;
    const start=Number(pan.value),end=start+span;
    if(viewSelect.value==='Scalp map'){panLabel.style.display='none';featureMaps(result,content);return;}
    panLabel.style.display=viewSelect.value==='Channel averages'?'none':'block';
    if(viewSelect.value==='Channel averages'){
      element('h3','Average over the full recording',content);
      const means=names.map(name=>{
        const finite=result.features[name].filter(Number.isFinite);
        return finite.length?finite.reduce((a,b)=>a+b,0)/finite.length:null;
      });
      const magnitude=Math.max(1e-30,...means.filter(Number.isFinite).map(Math.abs));
      const bars=element('div',undefined,content);
      bars.style.cssText='max-height:300px;overflow:auto;margin:10px 0';
      names.forEach((name,i)=>{
        const row=element('div',undefined,bars);row.style.cssText='display:grid;grid-template-columns:150px 1fr 90px;gap:10px;align-items:center;margin:8px 0';
        element('span',name,row);
        const track=element('div',undefined,row);track.style.cssText='position:relative;height:18px;border-left:1px solid #65717f;background:linear-gradient(90deg,transparent 49.8%,#65717f 50%,transparent 50.2%)';
        const bar=element('div',undefined,track),value=means[i];
        bar.style.cssText='position:absolute;top:2px;height:14px;background:'+(value<0?'#ed9191':'#7fb8ff')+';width:'+(Math.abs(value||0)/magnitude*50)+'%;left:'+(value<0?50-Math.abs(value)/magnitude*50:50)+'%';
        element('span',value===null?'—':value.toPrecision(4),row);
      });
      const table=element('table',undefined,content);table.className='preview-table';
      const header=element('tr',undefined,table);['Channel / feature','Mean','SD','Valid windows'].forEach(t=>element('th',t,header));
      names.forEach(name=>{
        const finite=result.features[name].filter(Number.isFinite),mean=finite.reduce((a,b)=>a+b,0)/finite.length;
        const sd=Math.sqrt(finite.reduce((a,b)=>a+(b-mean)**2,0)/finite.length);
        const row=element('tr',undefined,table);[name,finite.length?mean.toPrecision(4):'—',finite.length?sd.toPrecision(4):'—',finite.length].forEach(t=>element('td',t,row));
      });return;
    }
    plot(selected+' · over time',values,times,start,end);
    const finite=values.filter(Number.isFinite),mean=finite.reduce((a,b)=>a+b,0)/finite.length;
    element('p','Full-recording average: '+(finite.length?mean.toPrecision(4):'—'),content);
    plot('Distribution · full recording',values,times,start,end,true);
  }
  function chooseSource(){
    channelSelect.replaceChildren();const result=sources[Number(sourceSelect.value)]?.output;
    Object.keys(result?.features||{}).forEach(name=>element('option',name,channelSelect));
    pan.value=0;draw();
  }
  sourceSelect.onchange=chooseSource;
  channelSelect.onchange=viewSelect.onchange=duration.onchange=pan.oninput=draw;
  chooseSource();
}

const recordings = new Map();
const sessionKey = 'infinaid-python-workflow';
let defaults;
let busy = false;
const choices = {
  unit: ['µV', 'V'], parameter: ['Offset','Exponent'],
  mode: ['Common Average','Selected Channel','Selected Channel Average'],
  method: ['Absolute Band Power','Relative Band Power']
};

function element(tag, text, parent) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  parent?.append(item);
  return item;
}
function button(text, parent, action) {
  const item = element('button', text, parent);
  item.className = 'btn';
  item.onclick = action;
  return item;
}
function select(id) { selected = id; render(); }
function showHelp() {
  alert('Drag nodes from the library. Connect a right port to a left port. Select a loader to attach files. Run sends the recordings to this Python server. Connect visualization widgets to inspect completed outputs.');
}
function inspector() {
  const node = nodes.find(item => item.id === selected);
  if (!node) return inspectorEmpty();
  const panel = $('#inspector');
  panel.replaceChildren();
  const form = element('div', undefined, panel);
  form.className = 'form';
  element('h3',node.name,form);
  if (node.name.startsWith('Load ')) {
    element('label','Recording sent to the Python server when you run',form);
    const picker = element('input',undefined,form);
    picker.type = 'file';
    picker.accept = '.' + node.name.split(' ')[1].toLowerCase();
    if (node.name === 'Load SET') {
      picker.multiple = true;
      picker.accept = '.set,.fdt';
      element('small','Select the .set and its .fdt together when stored separately.',form);
    }
    element('small',(recordings.get(node.id)||[]).map(f=>f.name).join(', '),form);
    picker.onchange = async () => {
      recordings.set(node.id,[...picker.files]);delete node.availableChannels;delete node.originalChannels;node.params.channel_names=[];
      try {await readLoaderChannels(node);}catch(error){toast(error.message);}
      inspector();
    };
    button('Read channel names',form,async()=>{try{await readLoaderChannels(node);inspector();}catch(error){toast(error.message);}});
    if (node.name === 'Load XDF') button('List XDF streams', form, async () => {
      try {
        const data = new FormData();
        const file = recordings.get(node.id)?.[0];
        if (!file) throw Error('Select an XDF file first.');
        data.append('file',file);
        const res = await fetch('/api/streams',{method:'POST',body:data});
        const result = await res.json();
        if (!res.ok) throw Error(result.error);
        element('pre',result.map(s=>s.index+'  '+s.name+'  '+s.type+'  '+s.sfreq+' Hz').join('\n'),form);
      } catch (error) { toast(error.message); }
    });
  }
  for (const [key,initial] of Object.entries(defaults[node.name])) {
    if (['filename','window','total_fmin','total_fmax'].includes(key)) continue;
    if(key==='channel_names'){
      const names=node.originalChannels||node.availableChannels||[];
      if(names.length){
        const group=element('details',undefined,form);element('summary','Rename channels',group);
        names.forEach((name,index)=>{
          const label=element('label',name,group);label.style.cssText='display:block;margin-top:8px';
          const input=element('input',undefined,label);input.value=node.params.channel_names?.[index]||name;input.style.width='100%';
          input.onchange=()=>{
            const updated=node.params.channel_names?.length?[...node.params.channel_names]:[...names];
            updated[index]=input.value.trim();node.params.channel_names=updated;node.availableChannels=updated;
          };
        });
      }
      continue;
    }
    if(node.name==='Re-referencing' && key==='channel' && node.params.mode!=='Selected Channel')continue;
    if(node.name==='Re-referencing' && key==='channels' && node.params.mode!=='Selected Channel Average')continue;
    const field = element('div',undefined,form);
    field.className = 'field';
    const label = element('label',({recording_name:'Recording name for export',export_name:'Export filename',exclude_bad_epochs:'Exclude labelled bad epochs',window_size:'Window size (seconds)',overlap:'Overlap (%)',use_relative:'Enable mean ± multiplier × SD',std_multiplier:'SD multiplier',use_minimum:'Enable minimum SD',minimum_uv:'Minimum SD (µV)',use_maximum:'Enable maximum SD',maximum_uv:'Maximum SD (µV)',frequencies:'Notch frequencies (Hz, comma separated)',quality_factor:'Quality factor (frequency / bandwidth)'}[key] || key.replaceAll('_',' ')),field);
    if((node.name==='Channel Selector'&&key==='channels')||(node.name==='Re-referencing'&&['channel','channels'].includes(key))){
      channelControl(node,key,field);continue;
    }
    let options = choices[key];
    if(node.name==='Correlation'&&key==='mode')options=['Inter-channel','Between widgets'];
    if (node.name === 'Export Table' && key==='mode') options = ['temporal','summary'];
    if (node.name === 'Bandpower Asymmetry' && key === 'method') options = ['Log Power Ratio','Normalized Asymmetry'];
    const input = element(options?'select':'input',undefined,field);
    if (options) options.forEach(value=>element('option',value,input));
    if (typeof initial === 'boolean') input.type='checkbox';
    if (typeof initial === 'number') {input.type='number'; input.step='any';}
    input.id = 'param-'+key;
    label.htmlFor = input.id;
    const value = (key==='recording_name'||key==='export_name')?(node.params[key]||recordingName(node)):(node.params[key] ?? initial);
    if (typeof initial === 'boolean') input.checked=value;
    input.value = Array.isArray(value)?value.join(', '):value;
    input.onchange = () => {
      node.params[key] = typeof initial==='boolean'?input.checked:Array.isArray(initial)?input.value.split(',').map(s=>s.trim()).filter(Boolean):
        typeof initial==='number'?Number(input.value):input.value;
      render();
    };
  }
  if (node.output && visualizationNames.has(node.name)) button('Open visualization',form,()=>openVisualization(node));
  button('Run to this node',form,()=>run(node.id));
  button('Delete node',form,()=>{
    clearVisualizations();
    nodes = nodes.filter(n=>n!==node);
    edges = edges.filter(e=>e.from!==node.id&&e.to!==node.id);
    recordings.delete(node.id);
    selected=null; render();
  });
}
function scalpMap(parent, positions, values, limits, title) {
  parent.replaceChildren();
  const valid=positions.flatMap((p,i)=>p && Number.isFinite(values[i]) ? [{p,v:values[i]}] : []);
  if(valid.length<3){element('p','Scalp map requires at least three channels with known electrode positions.',parent);return;}
  const canvas=element('canvas',undefined,parent);
  canvas.width=600;canvas.height=530;canvas.style.cssText='width:100%;max-width:650px;display:block;margin:auto';
  const c=canvas.getContext('2d'),cx=300,cy=250,r=195;
  const [lo,hi]=limits,range=hi-lo||1;
  function color(v){
    const t=Math.max(0,Math.min(1,(v-lo)/range));
    const a=t<.5?[72,134,220]:[236,239,231],b=t<.5?[236,239,231]:[229,97,93],f=t<.5?t*2:(t-.5)*2;
    return 'rgb('+a.map((n,i)=>Math.round(n+(b[i]-n)*f)).join(',')+')';
  }
  c.save();c.beginPath();c.arc(cx,cy,r,0,2*Math.PI);c.clip();
  for(let y=-r;y<r;y+=4)for(let x=-r;x<r;x+=4){
    let total=0,weight=0;
    for(const {p,v} of valid){
      const d=(x/r-p[0])**2+(-y/r-p[1])**2,w=1/Math.max(d,1e-6);
      total+=w*v;weight+=w;
    }
    c.fillStyle=color(total/weight);c.fillRect(cx+x,cy+y,4,4);
  }
  c.restore();c.strokeStyle='#bdcbd5';c.lineWidth=2;c.beginPath();c.arc(cx,cy,r,0,2*Math.PI);
  c.moveTo(cx-17,cy-r+1);c.lineTo(cx,cy-r-26);c.lineTo(cx+17,cy-r+1);c.stroke();
  for(const {p} of valid){c.fillStyle='#162b36';c.beginPath();c.arc(cx+r*p[0],cy-r*p[1],3,0,7);c.fill();}
  c.fillStyle='#e6edf4';c.font='15px sans-serif';c.textAlign='center';c.fillText(title,cx,20);
  c.fillText('Left',45,cy);c.fillText('Right',555,cy);
  for(let x=0;x<300;x++){c.fillStyle=color(lo+range*x/299);c.fillRect(150+x,475,1,12);}
  c.fillStyle='#d6e1eb';c.font='12px sans-serif';c.fillText(lo.toPrecision(3),150,508);c.fillText(hi.toPrecision(3),450,508);
}
function featureMaps(result,parent) {
  const labels=Object.keys(result.features),data=Object.values(result.features);
  const control=element('label','Time ',parent),slider=element('input',undefined,control),time=element('output',undefined,control);
  control.style.cssText='display:flex;gap:12px;align-items:center';
  const holder=element('div',undefined,parent);
  slider.type='range';slider.min=0;slider.max=Math.max(0,result.times.length-1);slider.step=1;slider.value=0;slider.style.flex='1';
  let lo=Infinity,hi=-Infinity;
  data.forEach(row=>row.forEach(v=>{if(Number.isFinite(v)){lo=Math.min(lo,v);hi=Math.max(hi,v);}}));
  if(lo===hi){lo-=1;hi+=1;}
  function draw(){
    const i=Number(slider.value);time.value=Number(result.times[i]||0).toFixed(2)+' s';
    scalpMap(holder,result.positions||[],data.map(row=>row[i]),[lo,hi],'Feature across electrodes');
  }
  slider.oninput=draw;draw();
  element('p','Scalp colors use a fixed scale across time. Interpolation estimates values between electrodes.',parent);
  const list=element('div',undefined,parent);list.style.cssText='height:400px;overflow-y:auto';
  labels.forEach((name,i)=>{
    const row=element('div',undefined,list);row.style.cssText='height:100px;border-top:1px solid #46515e;padding:6px';
    element('small',name,row);
    const canvas=element('canvas',undefined,row);canvas.width=800;canvas.height=70;canvas.style.cssText='width:100%;height:70px';
    const c=canvas.getContext('2d'),finite=data[i].filter(Number.isFinite);
    if(!finite.length){c.fillStyle='#d6e1eb';c.fillText('No finite values',10,30);return;}
    let a=Infinity,b=-Infinity;finite.forEach(v=>{a=Math.min(a,v);b=Math.max(b,v);});
    const bins=Array(32).fill(0);finite.forEach(v=>bins[Math.min(31,Math.floor((v-a)/(b-a||1)*32))]++);
    const peak=Math.max(...bins);c.fillStyle='#8bbdf0';
    bins.forEach((n,k)=>c.fillRect(45+k*22,48-n/peak*40,20,n/peak*40));
    c.fillStyle='#d6e1eb';c.font='12px sans-serif';c.fillText(a.toPrecision(3),45,65);c.fillText(b.toPrecision(3),710,65);c.fillText('Count',0,12);c.fillText(String(peak),0,28);
  });
}
function icaResults(node,parent){
  const result=node.output,selection=element('select',undefined,parent);
  result.components.forEach(c=>{element('option','IC '+c.index,selection).value=c.index;});
  const map=element('div',undefined,parent);
  function draw(){
    const values=result.ica_maps?.[Number(selection.value)]||[];
    const peak=values.reduce((a,v)=>Math.max(a,Math.abs(v)),0)||1;
    scalpMap(map,result.ica_positions||[],values,[-peak,peak],'IC '+selection.value+' · component weights');
  }
  selection.onchange=draw;draw();
  element('p','Select components to remove, then run the downstream removal node.',parent);
  const wrap=element('div',undefined,parent);wrap.style.overflowX='auto';
  const table=element('table',undefined,wrap);table.className='preview-table';
  const head=element('tr',undefined,element('thead',undefined,table));
  ['Remove','Component','ICLabel','Brain','Muscle','Eye','Heart','Line noise','Channel noise','Other'].forEach(t=>element('th',t,head));
  const body=element('tbody',undefined,table),checks=[];
  for(const component of result.components){
    const row=element('tr',undefined,body),cell=element('td',undefined,row),check=element('input',undefined,cell);
    check.type='checkbox';check.checked=(node.params.exclude??result.components.filter(c=>c.remove).map(c=>c.index)).includes(component.index);
    checks.push({check,index:component.index});
    element('td','IC '+component.index,row);element('td',component.label,row);
    component.probabilities.forEach(v=>element('td',(100*v).toFixed(1)+'%',row));
    check.onchange=()=>{node.params.exclude=checks.filter(c=>c.check.checked).map(c=>c.index);render();};
    row.onclick=e=>{if(e.target!==check){selection.value=component.index;draw();}};
  }
  button('Use automatic threshold',parent,()=>{delete node.params.exclude;render();parent.replaceChildren();icaResults(node,parent);});
}

function showSignalComparison(node, panel) {
  const sources=node.output.view_inputs.map(id=>nodes.find(n=>n.id===id)).filter(n=>n?.output?.signal);
  const dialog=panel;dialog.replaceChildren();
  dialog.style.cssText='display:flex;flex-direction:column;gap:12px;height:100%;min-height:0;overflow:auto;padding:12px';
  if(!sources.length){element('p','Run the connected signal inputs first.',dialog);return;}
  const colors=['#72dbaf','#ffc04c','#7fb8ff','#ee94c8','#b9a1ff','#ff956d'];
  const enabled=new Set(sources.map(s=>s.id));
  const channels=[...new Set(sources.flatMap(s=>s.output.signal.channels))];
  const selectedChannels=new Set(channels.slice(0,Math.min(2,channels.length)));
  const controls=element('div',undefined,dialog);controls.style.cssText='display:flex;gap:16px;align-items:start;flex-wrap:wrap;flex-shrink:0';
  const dropdown=element('details',undefined,controls);dropdown.style.cssText='position:relative;min-width:170px';
  const summary=element('summary','Channels',dropdown);summary.style.cssText='cursor:pointer;padding:8px;border:1px solid #65717f;border-radius:6px';
  const choices=element('div',undefined,dropdown);choices.style.cssText='position:absolute;top:36px;left:0;z-index:2;max-height:250px;overflow:auto;min-width:180px;background:#252b32;padding:12px;border:1px solid #65717f;border-radius:6px';
  channels.forEach(name=>{
    const label=element('label',undefined,choices);label.style.cssText='display:flex;gap:8px;padding:6px';
    const check=element('input',undefined,label);check.type='checkbox';check.checked=selectedChannels.has(name);label.append(name);
    check.onchange=()=>{check.checked?selectedChannels.add(name):selectedChannels.delete(name);draw();};
  });
  function numeric(labelText,value) {
    const label=element('label',labelText,controls);
    const input=element('input',undefined,label);input.type='number';input.step='any';input.value=value;input.style.cssText='display:block;width:110px;padding:7px';
    return input;
  }
  const windowSize=numeric('Window (s)',5),ymin=numeric('Y min (µV)',''),ymax=numeric('Y max (µV)','');
  windowSize.min='.001';ymin.placeholder=ymax.placeholder='Auto';
  button('Auto Y',controls,()=>{ymin.value=ymax.value='';draw();});
  const mergeLabel=element('label',undefined,controls);mergeLabel.style.cssText='display:flex;align-items:center;gap:8px';
  const merge=element('input',undefined,mergeLabel);merge.type='checkbox';mergeLabel.append('Merge selected channels into one subplot');merge.onchange=()=>draw();
  const legend=element('div',undefined,dialog);legend.style.cssText='display:flex;gap:18px;flex-wrap:wrap;flex-shrink:0';
  sources.forEach((source,i)=>{
    const label=element('label',undefined,legend);label.style.cssText='display:flex;align-items:center;gap:7px;color:'+colors[i%colors.length];
    const check=element('input',undefined,label);check.type='checkbox';check.checked=true;
    label.append(source.name+' ('+source.id+')');
    check.onchange=()=>{check.checked?enabled.add(source.id):enabled.delete(source.id);draw();};
  });
  const status=element('div',undefined,dialog);status.style.cssText='font-size:12px;color:#b9c7d5;flex-shrink:0';
  const plots=element('div',undefined,dialog);plots.style.cssText='flex:1;min-height:0;overflow:auto;display:grid;gap:12px;grid-template-columns:1fr;align-content:start';
  const navigation=element('div',undefined,dialog);navigation.style.cssText='display:flex;align-items:center;gap:12px;flex-shrink:0';
  button('←',navigation,()=>{pan.value=Number(pan.value)-windowSize.valueAsNumber;draw();});
  const pan=element('input',undefined,navigation);pan.type='range';pan.min=0;pan.step='any';pan.value=0;pan.style.flex='1';pan.setAttribute('aria-label','Time position');
  button('→',navigation,()=>{pan.value=Number(pan.value)+windowSize.valueAsNumber;draw();});
  const time=element('output',undefined,navigation);
  const cache=new Map();
  function row(source,channel){
    const index=source.output.signal.channels.indexOf(channel);
    if(index<0)return null;
    const key=source.id+'/'+index;
    if(!cache.has(key)){
      const signal=source.output.signal;
      cache.set(key,signal.rows?new Float32Array(Uint8Array.from(atob(signal.rows[index]),c=>c.charCodeAt(0)).buffer):signal.values[index]);
    }
    return cache.get(key);
  }
  function draw(){
    const duration=windowSize.valueAsNumber,manual=ymin.value!==''||ymax.value!=='';
    if(!(Number.isFinite(duration)&&duration>0)||manual&&!(Number.isFinite(ymin.valueAsNumber)&&Number.isFinite(ymax.valueAsNumber)&&ymax.valueAsNumber>ymin.valueAsNumber)){
      status.textContent='Enter a positive time window and two ordered Y limits, or use Auto Y.';return;
    }
    const last=Math.max(...sources.map(s=>(s.output.signal.samples-1)/s.output.signal.sfreq));
    pan.max=Math.max(0,last-duration);pan.disabled=Number(pan.max)===0;
    const start=Number(pan.value),end=start+duration;
    time.value=start.toFixed(2)+' – '+end.toFixed(2)+' s';
    summary.textContent='Channels ('+selectedChannels.size+')';
    plots.replaceChildren();
    status.textContent='Time is relative to the start of each input. '+(manual?'Shared manual Y limits.':'Auto Y uses a shared scale for all traces within each subplot.');
    const used=new Set();
    const groups=merge.checked?[[...selectedChannels]]:[...selectedChannels].map(channel=>[channel]);
    for(const channelGroup of groups){
      const card=element('div',undefined,plots);card.style.cssText='background:#252c34;border:1px solid #45525f;border-radius:10px;padding:10px';
      element('strong',channelGroup.join(' · '),card);
      const traces=channelGroup.flatMap(channel=>sources.flatMap((source,i)=>{
        if(!enabled.has(source.id))return [];
        const values=row(source,channel);if(!values)return [];
        const signal=source.output.signal;
        used.add(source.id+'/'+signal.channels.indexOf(channel));
        // Older previews carry explicit, downsampled timestamps.
        const first=signal.times?signal.times.findIndex(t=>t>=start):Math.ceil(start*signal.sfreq);
        let stop=signal.times?signal.times.findIndex(t=>t>end):Math.floor(end*signal.sfreq)+1;
        if(stop<0)stop=values.length;
        return [{source,channel,values,first:Math.max(0,first<0?values.length:first),stop:Math.min(values.length,stop),color:colors[(merge.checked?i*channels.length+channels.indexOf(channel):i)%colors.length]}];
      }));
      if(merge.checked)traces.forEach(t=>{const label=element('small',t.channel+' · '+t.source.name+' ('+t.source.id+')',card);label.style.cssText='color:'+t.color+';margin-right:14px;display:inline-block';});
      if(!traces.length){element('p','No enabled input contains this channel.',card);continue;}
      let low=Infinity,high=-Infinity;
      traces.forEach(t=>{for(let j=t.first;j<t.stop;j++){const v=t.values[j]*1e6;if(Number.isFinite(v)){low=Math.min(low,v);high=Math.max(high,v);}}});
      if(manual){low=ymin.valueAsNumber;high=ymax.valueAsNumber;}
      if(low===Infinity){element('p','No samples in this time window.',card);continue;}
      if(low===high){low-=1;high+=1;}
      const canvas=element('canvas',undefined,card),width=Math.max(260,card.clientWidth-22),height=Math.max(220,Math.min(400,plots.clientHeight-60)),ratio=devicePixelRatio||1;
      canvas.style.cssText='width:100%;height:'+height+'px';canvas.width=width*ratio;canvas.height=height*ratio;
      const c=canvas.getContext('2d');c.scale(ratio,ratio);
      const left=18,right=width-80,top=24,bottom=height-32;
      c.font='11px Arial';c.strokeStyle='#42515e';c.fillStyle='#c8d5df';
      for(let k=0;k<=5;k++){const x=left+(right-left)*k/5;c.beginPath();c.moveTo(x,top);c.lineTo(x,bottom);c.stroke();c.fillText((start+duration*k/5).toFixed(1),x-7,height-12);}
      c.fillText('Time (s)',width/2-30,height-1);
      c.save();c.beginPath();c.rect(left,top,right-left,bottom-top);c.clip();
      traces.forEach(t=>{
        c.strokeStyle=t.color;c.lineWidth=1.4;c.beginPath();let connected=false;
        for(let j=t.first;j<t.stop;j++){
          const v=t.values[j]*1e6;if(!Number.isFinite(v)){connected=false;continue;}
          const seconds=t.source.output.signal.times?.[j]??j/t.source.output.signal.sfreq;
          const x=left+(seconds-start)/duration*(right-left),y=bottom-(v-low)/(high-low)*(bottom-top);
          if(connected)c.lineTo(x,y);else c.moveTo(x,y);connected=true;
        }c.stroke();
      });c.restore();
      c.strokeStyle='#c8d5df';c.beginPath();c.moveTo(width-65,top);c.lineTo(width-65,bottom);c.moveTo(width-69,top);c.lineTo(width-61,top);c.moveTo(width-69,bottom);c.lineTo(width-61,bottom);c.stroke();
      c.fillText(Number((high-low).toPrecision(3))+' µV',width-60,top+10);
    }
    for(const key of cache.keys())if(!used.has(key))cache.delete(key);
    if(!selectedChannels.size)element('p','Select channels to display.',plots);
  }
  windowSize.onchange=ymin.onchange=ymax.onchange=pan.oninput=draw;
  plots.addEventListener('wheel',e=>{if(e.shiftKey||Math.abs(e.deltaX)>Math.abs(e.deltaY)){e.preventDefault();pan.value=Number(pan.value)+(e.deltaX||e.deltaY)*windowSize.valueAsNumber/Math.max(1,plots.clientWidth);draw();}},{passive:false});
  let previousWidth=0,previousHeight=0;
  const observer=new ResizeObserver(()=>{
    if(!dialog.isConnected || !dialog.clientWidth)return;
    if(dialog.clientWidth===previousWidth&&dialog.clientHeight===previousHeight)return;
    previousWidth=dialog.clientWidth;previousHeight=dialog.clientHeight;draw();
  });
  observer.observe(dialog);
  const view=openViews.get(node.id);if(view)view.observer=observer;
  draw();
}

function graph() {
  return {nodes:nodes.map(({id,name,x,y,params})=>({id,name,x,y,params})),edges};
}
function restore(data) {
  if(!Array.isArray(data.nodes)||!Array.isArray(data.edges)||data.nodes.length>100)throw Error('Invalid workflow');
  const ids=new Set();
  for(const n of data.nodes){
    if(!Object.hasOwn(defaults,n.name)||!/^n\d+$/.test(n.id)||ids.has(n.id)||!Number.isFinite(n.x)||!Number.isFinite(n.y))throw Error('Invalid workflow node');
    ids.add(n.id);n.params={...defaults[n.name],...n.params};n.status='idle';delete n.output;
    if(n.name==='Export Table'&&!['summary','temporal'].includes(n.params.mode))n.params.mode='temporal';
    if(n.name==='Channel Selector'&&typeof n.params.channels==='string')n.params.channels=n.params.channels.split(',').map(s=>s.trim()).filter(Boolean);
  }
  if(data.edges.some(e=>!ids.has(e.from)||!ids.has(e.to)))throw Error('Invalid connection');
  clearVisualizations();
  nodes=data.nodes;edges=data.edges;seq=Math.max(0,...nodes.map(n=>Number(n.id.slice(1))))+1;
  recordings.clear();selected=null;render();
}
function saveFile(name,blob){
  const url=URL.createObjectURL(blob), link=document.createElement('a');
  link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function run(target){
  if(busy)return;
  clearVisualizations();
  busy=true;$('#runBtn').disabled=true;
  try {
    const g=graph();
    if(target){
      const required=new Set();
      function upstream(id){if(required.has(id))return;required.add(id);edges.filter(e=>e.to===id).forEach(e=>upstream(e.from));}
      upstream(target);g.nodes=g.nodes.filter(n=>required.has(n.id));g.edges=g.edges.filter(e=>required.has(e.to));
    }
    const data=new FormData();
    for(const n of g.nodes){
      if(n.name.startsWith('Load ')&&!recordings.get(n.id)?.length)throw Error('Select the recording for '+n.name+' ('+n.id+').');
      for(const file of recordings.get(n.id)||[])data.append(n.id,file);
    }
    data.append('graph',JSON.stringify(g));
    $('#runSummary').textContent='Processing on the Python server…';
    nodes.forEach(n=>{delete n.output;n.status='idle';}); render();
    const res=await fetch('/api/run',{method:'POST',body:data});
    const response=await res.json();
    if(!res.ok)throw Error(response.error);
    for(const n of nodes)if(response.results[n.id]){n.output=response.results[n.id];n.status='done';}
    const logPanel=$('#log');logPanel.replaceChildren();
    for(const file of response.downloads){
      const bytes=Uint8Array.from(atob(file.data),c=>c.charCodeAt(0));
      button('Download '+file.name,logPanel,()=>saveFile(file.name,new Blob([bytes])));
    }
    $('#runSummary').textContent='Completed '+g.nodes.length+' steps. Select a node to inspect its results.';
    render();
  } catch(error){$('#runSummary').textContent=error.message;} finally{busy=false;$('#runBtn').disabled=false;}
}
async function start(){
  defaults=await (await fetch('/defaults.json')).json();
  for(const [name,p] of Object.entries(defaults)){specs[name].coming=false;specs[name].params=p;}
  groups();$('#nodeSearch').oninput=groups;
  $('#newBtn').onclick=()=>{if(confirm('Clear this workflow?'))restore({nodes:[],edges:[]});};
  $('#runBtn').onclick=()=>run();
  
  $('#clearLog').onclick=()=>$('#log').replaceChildren();
  $('#sampleBtn').textContent='Add CSV pipeline';
  $('#sampleBtn').onclick=()=>{const a=addNode('Load CSV',40,100), b=addNode('Bandpass Filter',290,100), c=addNode('Power Feature Extraction',540,100);connect(a.id,b.id);connect(b.id,c.id);select(a.id);};
  $('#exportWorkflow').textContent='Workflow file';
  $('#exportWorkflow').onclick=()=>{
    const d=$('#modal');d.replaceChildren();$('#modalBg').classList.add('show');
    button('Download workflow JSON',d,()=>saveFile('eeg-workflow.json',new Blob([JSON.stringify(graph(),null,2)])));
    const input=element('input',undefined,d); input.type='file';input.accept='.json';
    input.onchange=async()=>{try{restore(JSON.parse(await input.files[0].text()));$('#modalBg').classList.remove('show');}catch(e){toast(e.message);}};
    button('Close',d,()=>$('#modalBg').classList.remove('show'));
  };
  function scale(value){zoom=Math.min(1.5,Math.max(.4,value));board.style.transform='scale('+zoom+')';board.style.transformOrigin='top left';$('#zoomLabel').textContent=Math.round(100*zoom)+'%';}
  $('#zoomIn').onclick=()=>scale(zoom+.1);$('#zoomOut').onclick=()=>scale(zoom-.1);
  $('#fitBtn').onclick=()=>scale(($('#canvas').clientWidth-20)/Math.max(1,...nodes.map(n=>n.x+200)));
  try{restore(JSON.parse(localStorage.getItem(sessionKey))||{nodes:[],edges:[]});}catch{restore({nodes:[],edges:[]});}
  $('#runSummary').textContent='Select a recording and run the connected workflow.';
}
start();
