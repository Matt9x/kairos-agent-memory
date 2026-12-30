'use strict';
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');

function inside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}

function checkExecutable(root, file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw Error('Choose an absolute executable path.');
  const actual = fs.realpathSync.native(file);
  if (inside(fs.realpathSync.native(root),actual) || !fs.statSync(actual).isFile()) {
    throw Error('Choose an installed interpreter outside this workspace.');
  }
  return actual;
}

class Transport {
  constructor(root, entry, db, node, python) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(SYSTEMROOT|WINDIR|TEMP|TMP|PATH|COMSPEC|LANG|SYSTEMDRIVE)$/i.test(key)));
    this.next = 1;
    this.waiting = new Map();
    this.closed = false;
    this.process = spawn(checkExecutable(root,node), [
      '--disable-warning=ExperimentalWarning',entry,'--repo',root,'--db',db,'--python',checkExecutable(root,python),
    ],{windowsHide:true,cwd:path.dirname(entry),env,stdio:'pipe'});
    this.process.stderr.resume();
    const stop = () => this.close();
    this.process.once('error',stop);
    this.process.stdin.on('error',stop);
    this.process.once('close',stop);
    createInterface({input:this.process.stdout,crlfDelay:Infinity}).on('line',line=>{
      let r;
      try { r=JSON.parse(line); } catch { return stop(); }
      const p=this.waiting.get(r?.id);
      if (!p) return stop();
      this.waiting.delete(r.id);
      clearTimeout(p.timer);
      if (r.ok===true && r.result) p.resolve(r.result);
      else p.reject(Error(/^[A-Z_]{2,50}$/.test(r?.error?.code) ? r.error.code : 'HOST_FAILED'));
    });
  }
  call(method,params={}) {
    if (this.closed) return Promise.reject(Error('HOST_CLOSED'));
    if (this.waiting.size>=64) return Promise.reject(Error('HOST_BUSY'));
    const id=String(this.next++);
    const message=JSON.stringify({id,method,params});
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.close(),15000);
      this.waiting.set(id,{resolve,reject,timer});
      this.process.stdin.write(message+'\n');
    });
  }
  close() {
    if (this.closed) return;
    this.closed=true;
    for (const p of this.waiting.values()) {
      clearTimeout(p.timer);
      p.reject(Error('HOST_UNAVAILABLE'));
    }
    this.waiting.clear();
    this.process.stdin.end();
    const child=this.process;
    const timer=setTimeout(()=>{ if (child.exitCode===null && !child.killed) child.kill(); },2000);
    timer.unref();
    child.once('close',()=>clearTimeout(timer));
  }
}
module.exports={Transport,inside,checkExecutable};
