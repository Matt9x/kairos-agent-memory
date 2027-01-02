// Research transport only. Read the current editor's explicit fixture, never grant edit authority.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';

const sha=b=>createHash('sha256').update(b).digest('hex');
function check(x){if(!x)throw new Error('Unverified task');}
const config=path.resolve(process.argv[2]);
const folder=path.dirname(config);
check(path.basename(config)==='active.json' && fs.statSync(config).size<=32000);
const ticket=JSON.parse(fs.readFileSync(config,'utf8'));
const root=process.cwd();
check(/^k[0-9a-f]{10}$/.test(ticket.key) && path.basename(root)==='fixture');
check(fs.realpathSync.native(root)===root && path.basename(folder)==='handoff');
function active(name,expected) {
  const file=path.join(root,ticket.key,name);
  check(fs.realpathSync.native(file)===file);
  const st=fs.lstatSync(file);
  check(st.isFile() && st.nlink===1 && st.size<=2097152);
  const content=fs.readFileSync(file);
  check(sha(content)===expected);
  return content;
}
const schema=(fields={})=>({type:'object',properties:fields,required:Object.keys(fields),additionalProperties:false});
const hints={readOnlyHint:true,destructiveHint:false,openWorldHint:false};
const tools=[
  {name:'lab_begin',description:'Open the active Python maintenance request with the context delivered to this editor. Call first.',inputSchema:schema()},
  {name:'lab_read',description:'Read the current callable declaration from disk. Use this once for missing or uncertain evidence before writing.',
   inputSchema:schema({view:{type:'string',enum:['signature','source'],description:'Signature only, or the declaration with a short source excerpt.'}})},
  {name:'lab_finish',description:'Send one final proposal for review. This does not edit files. Write one call to api using all provided variables once. Reuse selects a displayed previous call unchanged.',
   inputSchema:schema({action:{type:'string',enum:['write','reuse','abstain']},code:{type:'string',maxLength:2048,description:'api(x, limit=y) for write, empty string for reuse or abstain.'}})}
].map(t=>({...t,annotations:hints}));
const server=new Server({name:'kairos-active-task-lab',version:'1.0.0'},{capabilities:{tools:{}}});
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools}));
let began=false,read=false,finished=false,seq=0;
server.setRequestHandler(CallToolRequestSchema,async({params:{name,arguments:args}})=>{
  const now=performance.now();
  const q=args??{};
  const respond=(value,failed=false)=>{
    const argumentDigest=sha(JSON.stringify([name,q.action??null,q.code??null,q.view??null]));
    const payload={session:ticket.marker,step:++seq,name,value,argumentDigest,serverUs:Math.round((performance.now()-now)*1000)};
    return {isError:failed,content:[{type:'text',text:JSON.stringify(payload)}]};
  };
  try {
    active('adapter.py',ticket.docSha256);
    const raw=active('policy.py',ticket.sourceSha256);
    if(finished)return respond({blocked:'closed'});
    if(name==='lab_begin' && !Object.keys(q).length && !began){
      began=true;return respond(ticket.open);
    }
    if(!began)return respond({blocked:'begin_first'});
    if(name==='lab_read' && !read && ['signature','source'].includes(q.view) && Object.keys(q).length===1) {
      read=true;
      const data={signature:ticket.signature,variables:ticket.open.variables,
          instruction:'Use these local variables, exactly once each. Do not replace them with literals or formal names.'};
      if(q.view==='source') {
        const [start,end]=ticket.lines;
        check(Number.isInteger(start) && end>start && start>=0 && end-start<=12);
        data.excerpt=raw.toString('utf8').split(/\r?\n/).slice(start,end).join('\n').slice(0,1200);
      }
      return respond(data);
    }
    if(name==='lab_finish' && ['write','reuse','abstain'].includes(q.action) &&
       typeof q.code==='string' && q.code.length<=2048 && Object.keys(q).length===2) {
      finished=true;
      return respond({proposal:'received',stop:true});
    }
    return respond({blocked:'unsupported_or_repeated'});
  } catch {
    return respond({blocked:'context_changed'},true);
  }
});
await server.connect(new StdioServerTransport());
