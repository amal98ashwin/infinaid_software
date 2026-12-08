"""Offline packaging smoke check. Firebase is mocked only inside this test."""
import io
import json
from unittest.mock import patch
import numpy as np
import app as studio

from flask.testing import FlaskClient


class LocalAppClient(FlaskClient):
    def open(self, *args, **kwargs):
        kwargs.setdefault("base_url", "http://127.0.0.1:47391")
        return super().open(*args, **kwargs)


client = LocalAppClient(studio.app, studio.app.response_class)
client.environ_base["HTTP_ORIGIN"] = "http://127.0.0.1:47391"
for path in ('/', '/index.html', '/editor.js'):
    response = client.get(path)
    assert response.status_code == 302, (path, response.status_code, response.get_data(as_text=True))
assert client.get('/login').status_code == 200
if 'local_identity' in studio.app.view_functions:
    assert client.get('/local-identity').get_data(as_text=True) == 'Infinaid-EEG-Local-v1'
assert client.post('/api/run').status_code == 401
assert client.get('/auth/me').status_code == 401
assert client.post('/auth/login', json={'email':'test@example.com','password':'secret'}, headers={'Origin':'https://example.com'}).status_code == 403
assert client.post('/auth/login', data='email=test@example.com').status_code == 415
assert client.post('/auth/register', json={'email':'test@example.com','password':'secret','confirmPassword':'different'}).status_code == 400

identity = {'localId':'test-uid','email':'test@example.com','refreshToken':'mock-refresh','expiresIn':'3600'}
with patch.object(studio, 'firebase_request', return_value=identity) as firebase:
    response = client.post('/auth/register', json={'email':'test@example.com','password':'secret','confirmPassword':'secret'})
    assert response.status_code == 200, response.get_data(as_text=True)
    assert firebase.call_args.args[0] == 'accounts:signUp'
assert client.get('/').status_code == 200
assert client.get('/auth/me').json['uid'] == 'test-uid'
assert 'HttpOnly' in response.headers['Set-Cookie'] and 'SameSite=Strict' in response.headers['Set-Cookie']

# Exercise the actual bundled EEG processing stack through the authenticated API.
t = np.arange(2048) / 256
csv = 'Fp1,Fp2\n' + '\n'.join(f'{20*np.sin(2*np.pi*10*x)},{15*np.cos(2*np.pi*10*x)}' for x in t)
graph = {'nodes':[
    {'id':'n1','name':'Load CSV','params':{'sfreq':256,'unit':'µV'}},
    {'id':'n2','name':'Power Feature Extraction','params':{}},
    {'id':'n3','name':'View Signal','params':{}},
    {'id':'n4','name':'Export Table','params':{}}
], 'edges':[{'from':'n1','to':'n2'},{'from':'n1','to':'n3'},{'from':'n2','to':'n4'}]}
response = client.post('/api/run', data={'graph':json.dumps(graph),'n1':(io.BytesIO(csv.encode()),'example.csv')})
assert response.status_code == 200, response.get_data(as_text=True)
assert response.json['results']['n1']['signal']['channels'] == ['Fp1','Fp2']
assert response.json['results']['n2']['features']
assert response.json['downloads']

with studio._auth_lock:
    for account in studio._auth_sessions.values():
        account['expires'] = 0
with patch.object(studio,'firebase_request',return_value={'user_id':'test-uid','refresh_token':'refreshed','expires_in':'3600'}):
    assert client.get('/auth/me').status_code == 200
assert client.post('/auth/logout',json={}).status_code == 200
assert client.get('/auth/me').status_code == 401
assert client.post('/api/run').status_code == 401
with patch.object(studio,'firebase_request',side_effect=ValueError('Invalid credentials')):
    assert client.post('/auth/login',json={'email':'test@example.com','password':'secret'}).status_code == 400
assert client.get('/').status_code == 302
with patch.object(studio, 'firebase_request', return_value=identity) as firebase:
    assert client.post('/auth/login', json={'email':'test@example.com','password':'secret'}).status_code == 200
    assert firebase.call_args.args[0] == 'accounts:signInWithPassword'
with studio._auth_lock:
    for account in studio._auth_sessions.values():
        account['end'] = 0
assert client.get('/auth/me').status_code == 401
with patch.object(studio,'firebase_request',return_value={}) as firebase:
    assert client.post('/auth/reset',json={'email':'test@example.com'}).status_code == 200
    assert firebase.call_args.args[1]['requestType'] == 'PASSWORD_RESET'
# Production has no bypass flag or test login; patching ended at each with-block.
print('PASS: authentication gate, registration, login failure, reset, refresh, logout and EEG pipeline.')
