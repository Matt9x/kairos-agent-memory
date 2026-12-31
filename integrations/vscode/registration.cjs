'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

function read(file) {
  try {
    const stat=fs.lstatSync(file);
    if(!stat.isFile() || stat.nlink!==1)throw Error('UNSAFE_REGISTRATION');
    return fs.readFileSync(file,'utf8');
  } catch(error) {
    if(error.code==='ENOENT')return null;
    throw error;
  }
}

// A controller has authority for one exact durable snapshot. Never adopt a peer's
// executable paths, consumer bindings or replacement grants in a running instance.
class Registration {
  constructor(folder) {
    if(!folder)return;
    this.folder=folder;
    this.file=path.join(folder,'registration-v1.json');
    this.lock=path.join(folder,'registration-v1.lock');
    try {this.raw=read(this.file);} catch {this.stale=true;}
  }
  current() {
    if(!this.file || this.stale)return false;
    try {if(read(this.file)===this.raw)return true;} catch {}
    this.stale=true;
    return false;
  }
  watch(onChange) {
    this.onChange=onChange;
    if(!this.folder || this.watcher || !fs.existsSync(this.folder))return;
    // Best effort for visible UI. API and mutation checks always read the snapshot.
    try {
      this.watcher=fs.watch(this.folder,{persistent:false},(_,name)=>{
        if(!name || name.toString().toLowerCase()===path.basename(this.file))this.onChange?.();
      });
      this.watcher.on('error',()=>this.dispose());
    } catch {}
  }
  dispose() {
    this.onChange=undefined;
    this.watcher?.close();
    this.watcher=undefined;
  }
  async change(task) {
    if(!this.current())throw Error('REGISTRATION_CHANGED');
    if(this.writer)throw Error('REGISTRATION_BUSY');
    fs.mkdirSync(this.folder,{recursive:true});
    if(this.onChange)this.watch(this.onChange);
    const nonce=randomUUID();
    try {fs.writeFileSync(this.lock,nonce,{flag:'wx',mode:0o600,flush:true});}
    catch(error) {
      if(error.code==='EEXIST')throw Error('REGISTRATION_BUSY');
      throw error;
    }
    this.writer=nonce;
    try {
      if(!this.current())throw Error('REGISTRATION_CHANGED');
      return await task();
    } finally {
      this.writer=undefined;
      // No expiry, takeover, or deletion of an unknown/abandoned writer's lock.
      if(read(this.lock)===nonce)fs.unlinkSync(this.lock);
    }
  }
  write(config) {
    if(!this.writer || read(this.lock)!==this.writer || !this.current())throw Error('REGISTRATION_CHANGED');
    const bytes=JSON.stringify({...config,revision:randomUUID()});
    const temp=this.file+'.'+randomUUID()+'.tmp';
    fs.writeFileSync(temp,bytes,{flag:'wx',mode:0o600,flush:true});
    fs.renameSync(temp,this.file);
    this.raw=bytes;
  }
}
module.exports={Registration};
