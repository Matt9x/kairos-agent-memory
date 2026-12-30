"""Local transport adapter for the actual Codex and OpenCode CLI clients.

No task answer, upstream reference or scoring endpoint is visible to the model.
Each model action must be relayed back by the real client as an MCP result.
"""
from __future__ import annotations
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from socketserver import TCPServer
import inspect, json, os, re, shutil, sys, tempfile, threading, time
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
sys.path.insert(0,str(HERE/'clients'))
import codex_client, opencode_client
from model_io import Engine,compact,sha,ms
from acquire import read,check,put,Skip

ALLOWED=('lab_begin','lab_read','lab_finish')
CLIENTS={'codex':codex_client,'opencode':opencode_client}
ENDPOINT={'codex':'/v1/responses','opencode':'/v1/chat/completions'}
LIMIT=5
USER=("Complete the active Python adapter through the lab tools. Open the task first. Propose one direct api(...) call "
      "using every supplied local variable exactly once. No constants, other names, expressions, attributes, unpacking "
      "or imports. Use one tool at a time and stop after lab_finish. After the receipt reply Done without more calls.")
HINT=(" Use the context delivered by lab_begin when relevant. If the signature is missing and you cannot use the prior "
      "unchanged, call lab_read before proposing. If the current signature is already present, avoid another read. "
      "Select reuse with empty code only to copy an eligible prior exactly.")

class WireFailure(Exception):pass
def ensure(v,tag):
    if not v:raise WireFailure(tag)

def texts(x):
    if isinstance(x,str):return [x]
    ensure(isinstance(x,list) and all(isinstance(a,dict) and 'text' in a for a in x),'nontext')
    return [a['text'] for a in x]
def scrub(s):
    # Only generated workspace paths and host-generated context can occur.
    # Canonicalize transient absolute project paths before the local model call.
    s=re.sub(r'(?i)(?:[a-z]:[\\/])(?:[^\n<>"\x00]*?[\\/])?fixture\b','/fixture',s)
    s=re.sub(r'(?i)(?:[a-z]:[\\/])(?:Users|CodexTasks)[\\/][^\n<>"\x00]+','/lab',s)
    return s
def item_text(x):return scrub('\n'.join(texts(x)))
def trace_item(outputs,marker):
    values=[]
    for item in texts(outputs):
        try:q=json.loads(item)
        except (json.JSONDecodeError,TypeError):continue
        if type(q) is dict and set(q).intersection(('session','step','name','argumentDigest')):
            ensure(q.get('session')==marker,'foreign_tool_receipt')
            ensure({'step','name','value','serverUs','argumentDigest'}<=set(q),'truncated_tool_receipt')
            values.append(q)
    ensure(len(values)<=1,'duplicate_tool_receipt')
    ensure(len(values)==1,'missing_tool_receipt')
    return values[0]

def functions(body,client):
    native={}
    if client=='codex':
        for t in body['tools']:
            if t.get('name')==codex_client.NAMESPACE:
                ensure(t['type']=='namespace','namespace')
                for tool in t['tools']:native[tool['name']]=tool
            else:ensure(t.get('name') in ('list_mcp_resources','list_mcp_resource_templates',
                                    'read_mcp_resource','message_user'),'unexpected_codex_tool')
    else:
        for t in body['tools']:
            func=t['function'];name=func['name']
            ensure(name.startswith('kairos_lab_'),'unexpected_opencode_tool')
            native[name.removeprefix('kairos_')]=func
    ensure(set(native)==set(ALLOWED),'tool_roster')
    return [dict(type='function',function=dict(name=k,description=native[k]['description'],
            parameters=native[k]['parameters'])) for k in ALLOWED]

def unwrap(body,client,marker):
    messages=[];observed=[]
    if client=='codex':
        if body.get('instructions'):messages.append(dict(role='system',content=scrub(body['instructions'])))
        for m in body['input']:
            typ=m.get('type','message')
            if typ=='message':
                role=m['role']
                ensure(role in ('user','assistant','system','developer'),'unexpected_role')
                messages.append(dict(role='system' if role=='developer' else role,content=item_text(m['content'])))
            elif typ=='function_call':
                ensure(m['name'] in ALLOWED and m.get('namespace')==codex_client.NAMESPACE,'wrong_namespace')
                messages.append(dict(role='assistant',content='',tool_calls=[dict(function=dict(name=m['name'],arguments=json.loads(m['arguments']))) ]))
            elif typ=='function_call_output':
                q=trace_item(m['output'],marker);observed.append(q)
                messages.append(dict(role='tool',tool_name=q['name'],content=compact(q['value']).decode()))
            else:raise WireFailure('unexpected_codex_item')
    else:
        for m in body['messages']:
            role=m['role']
            msg=dict(role=role,content=item_text(m.get('content') or ''))
            if role=='tool':
                q=trace_item(m['content'],marker);observed.append(q)
                msg.update(tool_name=q['name'],content=compact(q['value']).decode())
            if m.get('tool_calls'):
                ensure(len(m['tool_calls'])==1,'call_count')
                func=m['tool_calls'][0]['function']
                name=func['name'].removeprefix('kairos_')
                ensure(name in ALLOWED,'wrong_name')
                msg.update(tool_calls=[dict(function=dict(name=name,arguments=json.loads(func['arguments'])))])
            messages.append(msg)
    return messages,observed

def response(client,n,name,args,text,model,cost):
    if client=='codex':
        item=({'type':'function_call','namespace':codex_client.NAMESPACE,'name':name,'arguments':compact(args).decode(),
               'id':'fc_'+str(n),'call_id':'call_'+str(n)} if name else
              {'type':'message','id':'msg_'+str(n),'role':'assistant','content':[{'type':'output_text','text':text or 'Done'}]})
        return codex_client.sse_response('resp_'+str(n),item)
    delta=({'role':'assistant','tool_calls':[{'index':0,'id':'call_'+str(n),'type':'function',
         'function':{'name':'kairos_'+name,'arguments':compact(args).decode()}}]} if name else
         {'role':'assistant','content':text or 'Done'})
    def chunk(change,finish=None):
        return dict(id='chatcmpl-'+str(n),object='chat.completion.chunk',created=int(time.time()),
                    model=model,choices=[dict(index=0,delta=change,finish_reason=finish)])
    last=chunk({},'tool_calls' if name else 'stop')
    last['usage']=dict(prompt_tokens=cost['inputTokens'],completion_tokens=cost['outputTokens'],
                       total_tokens=cost['inputTokens']+cost['outputTokens'])
    return (''.join('data: '+json.dumps(obj)+'\n\n' for obj in [chunk(delta),last])+'data: [DONE]\n\n').encode()

class Loopback(ThreadingHTTPServer):
    daemon_threads=False
    block_on_close=True
    def server_bind(self):
        TCPServer.server_bind(self)
        self.server_name,self.server_port=self.server_address

class Handler(BaseHTTPRequestHandler):
    timeout=15
    def log_message(self,*args):pass
    def do_POST(self):
        run=self.server.run
        try:
            ensure(self.path==ENDPOINT[run.client] and self.client_address[0]=='127.0.0.1','wrong_route')
            ensure('Authorization' not in self.headers and 'Cookie' not in self.headers,'unexpected_auth')
            size=int(self.headers.get('content-length',-1))
            ensure(0<size<200000,'size')
            raw=self.rfile.read(size)
            body=json.loads(raw)
            ensure(body.get('stream') and body['model']==run.engine.name,'wrong_model')
            with run.lock:data=run.turn(body,raw)
            self.send_response(200)
            self.send_header('Content-Type','text/event-stream')
            self.send_header('Content-Length',str(len(data)))
            self.end_headers();self.wfile.write(data)
        except Exception as err:
            safe=str(err) if isinstance(err,WireFailure) else type(err).__name__
            if re.fullmatch(r'Local HTTP status \d+',str(err)):safe='local_http_'+str(err)[-3:]
            with run.lock:
                if not run.failure:run.failure=safe
            self.send_error(400)

def action(call):
    """Malformed model actions are measured failures. Do not forward them to an MCP client."""
    if type(call) is not list or not call:return 'invalid_arguments'
    if len(call)!=1:return 'parallel_actions'
    if type(call[0]) is not dict or type(call[0].get('function')) is not dict:return 'invalid_arguments'
    fn=call[0]['function']
    name=fn.get('name')
    if name not in ALLOWED:return 'unknown_tool'
    a=fn.get('arguments')
    if type(a) is not dict:return 'invalid_arguments'
    if name=='lab_begin':return None if a=={} else 'invalid_arguments'
    if name=='lab_read':
        return None if set(a)=={'view'} and a['view'] in ('signature','source') else 'invalid_arguments'
    if set(a)!={'action','code'} or a['action'] not in ('write','reuse','abstain'):return 'invalid_arguments'
    if type(a['code']) is not str or len(a['code'])>2048:return 'invalid_arguments'
    if any(0xd800<=ord(c)<=0xdfff for c in a['code']):return 'invalid_arguments'
    return None

class Request:
    def __init__(self,client,engine,seed,ticket,prompt):
        self.client=client;self.engine=engine;self.seed=seed;self.ticket=ticket;self.prompt=prompt
        self.steps=[];self.sent=[];self.receipts=[];self.failure=None
        self.modelStarts=0;self.closed=False
        self.lock=threading.Lock();self.proposal=None;self.stop=None;self.started=time.perf_counter()

    def turn(self,body,raw):
        ensure(not self.closed and not self.failure,'after_stop')
        n=len(self.steps)
        ensure(n<LIMIT,'too_many_requests')
        tools=functions(body,self.client)
        messages,receipts=unwrap(body,self.client,self.ticket['marker'])
        ensure(any(m['role']=='user' and self.prompt in m['content'] for m in messages),'prompt_missing')
        ensure(len(receipts)==len(self.sent) and len(self.receipts)<=len(receipts),'wire_rounds')
        for i,q in enumerate(receipts):
            ensure(q['step']==i+1 and q['name']==self.sent[i][0],'wrong_receipt')
            if i<len(self.receipts):ensure(self.receipts[i]==q,'changed_receipt')
        if len(receipts)>len(self.receipts):
            q=receipts[-1];name,args=self.sent[-1];value=q['value']
            ensure(q['argumentDigest']==sha(compact([name,args.get('action'),args.get('code'),args.get('view')])),
                   'changed_tool_arguments')
            ensure(value.get('blocked')!='context_changed','stale_editor')
            if name=='lab_begin' and 'blocked' not in value:ensure(value==self.ticket['open'],'wrong_handoff')
            if name=='lab_read' and 'blocked' not in value:ensure(value.get('signature')==self.ticket['signature'],'wrong_read')
            if name=='lab_finish' and value.get('proposal')=='received':
                ensure(self.proposal is None,'repeated_proposal')
                self.proposal=args
            self.receipts.append(q)
        now=time.perf_counter()
        self.modelStarts+=1
        try:val,cost=self.engine.request(messages,self.seed+n,tools=tools)
        except BaseException:
            self.closed=True
            raise
        item=dict(round=n+1,httpIn=len(raw),clientDelayMs=round((now-self.started)*1000,2),**cost)
        self.steps.append(item)
        calls=val.get('tool_calls') if type(val) is dict else 'invalid'
        plain=val.get('content') if type(val) is dict else ''
        if type(plain) is not str:plain=''
        name=None;args={}
        if calls is not None and calls!=[]:
            issue=action(calls)
            if n+1==LIMIT:self.stop='budget'
            elif issue:self.stop=issue
            elif self.proposal is not None:self.stop='after_finish'
            elif cost['done']!='stop':self.stop='length'
            else:
                f=calls[0]['function']
                name=f['name'];args=f['arguments']
                self.sent.append((name,args))
            if not name:plain='Stopped.'
        elif not self.proposal:self.stop='no_proposal' if cost['done']=='stop' else 'length'
        # No untrusted free prose needs to cross into a UI. The endpoint preserves
        # the model's terminal text in memory only and excludes it from receipts.
        item['selected']=name if name else 'text'
        if not name:self.closed=True
        if name=='lab_read' and args.get('view') in ('source','signature'):item['view']=args['view']
        data=response(self.client,n,name,args,plain,self.engine.name,cost)
        item.update(httpOut=len(data),promptBytes=len(compact(messages)),toolSchemaDigest=sha(compact(tools)))
        self.started=time.perf_counter()
        return data

    def run(self,home,repo,active,timeout=180):
        http=Loopback(('127.0.0.1',0),Handler)
        http.run=self
        runner=threading.Thread(target=http.serve_forever,kwargs=dict(poll_interval=.05),daemon=True)
        runner.start()
        command=[shutil.which('node.exe'),'--disable-warning=ExperimentalWarning',str(HERE/'active-server.mjs'),str(active.resolve())]
        try:
            result=CLIENTS[self.client].run(home,repo,'http://127.0.0.1:'+str(http.server_port)+'/v1',
                           self.engine.name,command,self.prompt,timeout)
        finally:
            http.shutdown();http.server_close();runner.join(3)
            ensure(not runner.is_alive(),'server_still_running')
        return result

def episode(client,engine,seed,ticket,repo,where,hint=False):
    ensure(client in CLIENTS,'client')
    where=where.resolve()
    where.mkdir(parents=True)
    active=where/'handoff/active.json'
    put(active,ticket)
    req=Request(client,engine,seed,ticket,USER+(HINT if hint else ''))
    with tempfile.TemporaryDirectory(prefix='cli-',dir=where.parent.parent,ignore_cleanup_errors=True) as temp:
        result=req.run(Path(temp)/'pr',repo.resolve(),active)
    ack=[]
    for q in req.receipts:
        item=q['value']
        ack.append(dict(name=q['name'],serverUs=q['serverUs'],digest=sha(compact(item)),argumentDigest=q['argumentDigest'],
            prior=bool(item.get('prior')),signature=bool(item.get('signature')),
            excerpt=bool(item.get('excerpt')),decision=item.get('blocked')))
    data=dict(client=client,run=result,turns=req.steps,events=ack,proposal=req.proposal,stop=req.stop,error=req.failure,
        stepNames=[s[0] for s in req.sent],modelStarts=req.modelStarts)
    put(where/'result.json',data)
    return data
