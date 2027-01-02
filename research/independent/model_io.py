"""Offline, per-trial Ollama calls. Use a dedicated local-only host, never a public endpoint."""
import hashlib,http.client,json,time,sys
from pathlib import Path
from acquire import check,read,sha
MODELS={'qwen3:4b-instruct-2507-q8_0':'aa7252f68dda4d25dfffa65b3760af6d2c3231a140c0060c78d444686d98a374',
        'qwen2.5-coder:7b':'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364'}
CONTEXT=8192
OUTPUT=180
def compact(v):
    return json.dumps(v,ensure_ascii=False,separators=(',',':')).encode()
def ms(start):return round((time.perf_counter()-start)*1000,3)

class Engine:
    def __init__(self,ready,model):
        self.ready=read(ready)
        assert self.ready['disabled'] and self.ready['cloudOffMessage']
        assert self.ready['models']==MODELS and model in MODELS
        self.name=model
        self.port=self.ready['port']
        assert type(self.port) is int and 0<self.port<65536
        assert self.call('version')['version']==self.ready['version']
        self.verify()

    def verify(self):
        selected=[x for x in self.call('tags')['models'] if x['name'].split('/')[-1]==self.name]
        assert len(selected)==1 and not selected[0].get('remote_host') and not selected[0].get('remote_model')
        assert selected[0]['digest'].removeprefix('sha256:')==MODELS[self.name]
    def call(self,route,data=None):
        assert route in ('tags','version','ps','chat','generate')
        wire=http.client.HTTPConnection('127.0.0.1',self.port,timeout=110)
        try:
            wire.request('POST' if data else 'GET','/api/'+route,body=compact(data) if data else None,headers={'Content-Type':'application/json'})
            r=wire.getresponse()
            raw=r.read(1048577)
            if r.status!=200 or len(raw)>1048576:raise RuntimeError('Local HTTP status '+str(r.status))
            return json.loads(raw)
        finally:wire.close()

    def request(self,messages,seed,tools=None,fmt=None):
        b={'model':self.name,'messages':messages,'stream':False,'keep_alive':'12m',
           'options':{'num_ctx':CONTEXT,'temperature':0.2,'num_predict':OUTPUT,'seed':seed,'num_gpu':99,'num_thread':4}}
        if tools:b['tools']=tools
        if fmt:b['format']=fmt
        start=time.perf_counter()
        r=self.call('chat',b)
        val=r['message']
        assert r['model'].split('/')[-1]==self.name and r['done']
        it,ot=r['prompt_eval_count'],r.get('eval_count',0)
        assert type(it) is int and type(ot) is int and 0<it and 0<=ot<=OUTPUT and it+ot<CONTEXT
        costs=dict(inputTokens=it,outputTokens=ot,contextLimit=CONTEXT,modelMs=ms(start),done=r.get('done_reason'),
            requestDigest=sha(compact(b)),responseDigest=sha(compact(val)),requestBytes=len(compact(b)),
            loadMs=round(r.get('load_duration',0)/1000000,3))
        return val,costs
    def warm(self):
        self.request([dict(role='user',content='Return the single word ready.')],1008)
        r=[x for x in self.call('ps')['models'] if x['name'].split('/')[-1]==self.name]
        assert len(r)==1 and r[0]['size_vram']>3700000000
        return dict(gpu=r[0]['size_vram'],size=r[0]['size'],ctx=r[0].get('context_length'))
    def cold_start(self):
        """Load an empty context. Only pre-prompt failures may retry. No task input is sent here."""
        for attempt in range(3):
            try:
                self.unload()
                self.verify()
                reply=self.call('generate',dict(model=self.name,prompt='',stream=False,keep_alive='12m',
                        options={'num_ctx':CONTEXT,'num_gpu':99,'num_thread':4}))
                assert reply.get('done') and not reply.get('eval_count') and not reply.get('prompt_eval_count')
                active=[r for r in self.call('ps')['models'] if r['name'].split('/')[-1]==self.name]
                assert len(active)==1 and active[0]['size_vram']>=3700000000 and active[0]['context_length']==CONTEXT
                return dict(attempts=attempt+1,gpu=active[0]['size_vram'],size=active[0]['size'])
            except (RuntimeError,OSError,http.client.HTTPException):
                if attempt==2:raise
                time.sleep(3*(attempt+1))
    def unload(self):
        self.call('generate',dict(model=self.name,prompt='',stream=False,keep_alive=0))
        for i in range(40):
            if not any(x['name'].split('/')[-1]==self.name for x in self.call('ps')['models']):return
            time.sleep(.25)
        raise RuntimeError('Model did not unload')
if __name__=='__main__':
    for model in MODELS:
        e=Engine(Path(sys.argv[1]),model)
        try:
            print(model,e.warm(),flush=True)
            msg=[dict(role='user',content='Please call lab_begin with no arguments to receive the adapter task.')]
            tools=[dict(type='function',function=dict(name='lab_begin',description='Open current task',
                    parameters=dict(type='object',properties={},required=[])))]
            result,cost=e.request(msg,8124,tools=tools)
            print('tool call',bool(result.get('tool_calls')),'tokens',cost['inputTokens'],cost['outputTokens'],flush=True)
        except Exception as exc:
            print('model probe',type(exc).__name__,str(exc) if str(exc).startswith('Local HTTP') else '',flush=True)
        finally:e.unload()
