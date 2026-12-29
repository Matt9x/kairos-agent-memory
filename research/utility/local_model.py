"""Local-only, fixed-output Python call proposal. No cloud clients or credentials."""
import json
from pathlib import Path
import time
from urllib.request import build_opener, ProxyHandler, Request

MODELS = ("qwen2.5-coder:7b", "qwen3:4b-instruct-2507-q8_0")
LIMIT = 112
CTX = 4096
SYSTEM = """You maintain a Python adapter. The exact function is already bound to the local variable api. It is NOT a module. Produce one tool action as JSON. Accuracy comes first; avoid needless reads. If information is insufficient, inspect the CURRENT declaration before editing instead of guessing argument names. A prior example can be out of date. If you choose to apply it verbatim, select reuse. When writing, output only api(...) using each given variable exactly once. No constants, imports, dotted names, receiver, additional variables, quotes, unpacking, or surrounding code.
Tool formats:
{"action":"inspect","code":""} requests the current declaration if not shown.
{"action":"reuse","code":""} applies an available previous example exactly.
{"action":"write","code":"api(x, limit=y)"} writes your own call (example syntax for inputs x and y only)."""

def request_local(port, route, body=None, timeout=120):
    url = f'http://127.0.0.1:{int(port)}/api/{route}'
    request = Request(url, data=None if body is None else json.dumps(body).encode(),
                      headers={'Content-Type': 'application/json'})
    with build_opener(ProxyHandler({})).open(request, timeout=timeout) as r:
        return json.load(r)


class LocalModel:
    def __init__(self, settings, model):
        config = json.loads(Path(settings).read_text(encoding='utf8'))
        assert config['disabled'] and config['cloudOffMessage'] and model in MODELS
        self.port = int(config['port'])
        self.model = model
        self.digest = config['models'][model]
        self.version = request_local(self.port, 'version')['version']
        assert self.version == config['version']
        assert any(m['name'].split('/')[-1] == model and m['digest'].removeprefix('sha256:') == self.digest
                   for m in request_local(self.port, 'tags')['models'])

    def ask(self, prompt, allow, seed):
        schema = {'type':'object','properties': {
            'action': {'type':'string','enum':list(allow)}, 'code':{'type':'string'}
        },'required':['action','code'],'additionalProperties':False}
        payload = {'model':self.model, 'stream':False, 'format':schema, 'keep_alive':'3m',
                   'messages':[{'role':'system','content':SYSTEM}, {'role':'user','content':prompt}],
                   'options':{'temperature':0.2,'seed':seed,'num_ctx':CTX,'num_predict':LIMIT,
                              'num_gpu':99,'num_thread':4}}
        t0 = time.perf_counter()
        response = request_local(self.port, 'chat', payload)
        wall_ms = (time.perf_counter() - t0) * 1000
        assert response['done'] and response['model'].split('/')[-1] == self.model
        counts = {'input':response['prompt_eval_count'], 'output':response['eval_count'],
                  'requestMs':round(wall_ms,3),'loadMs':round(response['load_duration']/1e6,3),
                  'evalMs':round(response['eval_duration']/1e6,3), 'end':response.get('done_reason')}
        assert counts['input'] + counts['output'] < CTX
        try:
            decoded = json.loads(response['message']['content'])
            action, code = decoded['action'],decoded['code']
            if action not in allow or type(code) is not str or counts['end'] != 'stop':
                raise ValueError()
        except (ValueError,TypeError,KeyError):
            return 'invalid', '', counts
        return action, code.strip() if action=='write' else '', counts

    def resident(self):
        active=[m for m in request_local(self.port,'ps')['models'] if m['name']==self.model]
        if len(active)!=1:raise RuntimeError('missing local model')
        return {'model':self.model,'bytes':active[0].get('size'),'gpuBytes':active[0].get('size_vram')}

    def unload(self):
        request_local(self.port,'generate',{'model':self.model,'prompt':'','stream':False,'keep_alive':0})
        for _ in range(60):
            if not any(m['name']==self.model for m in request_local(self.port,'ps')['models']):
                time.sleep(2)
                break
            time.sleep(.5)

if __name__ == '__main__':
    import sys
    for name in MODELS:
        engine=LocalModel(sys.argv[1],name)
        try:
            for _ in range(2):
                a,c,cost=engine.ask('Write a call to api for the variables items and cap. Pass the batch as data and the cap as limit. Current declaration: api(data, *, limit).', ['write'], 822)
                print(name,a,c == 'api(items, limit=cap)',cost,flush=True)
            print('GPU bytes', [m.get('size_vram') for m in request_local(engine.port,'ps')['models'] if m['name']==name],flush=True)
        finally:
            engine.unload()
