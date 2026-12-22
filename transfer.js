(() => {
  'use strict';
  const base = new URL('.', document.currentScript.src);
  const aad = new TextEncoder();
  const url = path => new URL(path, base).href;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const shortWait = job => Promise.race([job.catch(() => null), pause(800).then(() => null)]);

  // Use an inactivity timeout. A slow connection that is still delivering
  // data should never be cut off by a total-transfer deadline.
  async function receive(path, bytes, report, job, signal) {
    const control = new AbortController();
    const stop = () => control.abort();
    let timer;
    function activity() {
      clearTimeout(timer);
      timer = setTimeout(stop, 14000);
    }
    const start = job.offset || 0;
    activity();
    signal?.addEventListener('abort', stop, {once:true});
    try {
      const headers = start ? {Range:'bytes=' + start + '-'} : {};
      const response = await fetch(url(path), {
        headers, credentials:'omit', referrerPolicy:'no-referrer',
        cache: job.retry ? 'reload' : 'default', signal:control.signal
      });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const range = response.headers.get('content-range') || '';
      if (response.status === 206) {
        if (!bytes || !range.startsWith('bytes ' + start + '-')) {
          job.offset = 0;
          throw Error('Unexpected range');
        }
      } else {
        job.offset = 0;
      }
      if (!bytes) return new Uint8Array(await response.arrayBuffer());
      job.buffer ||= new Uint8Array(bytes);
      function append(data) {
        if (!data.length) return;
        if (job.offset + data.length > bytes) {
          job.offset = 0;
          throw Error('Too many bytes');
        }
        job.buffer.set(data, job.offset);
        job.offset += data.length;
        activity();
        report(job.offset);
      }
      if (response.body?.getReader) {
        const reader = response.body.getReader();
        try {
          while (true) {
            const {value,done} = await reader.read();
            if (done) break;
            append(value);
          }
        } finally {
          reader.releaseLock();
        }
      } else append(new Uint8Array(await response.arrayBuffer()));
      if (job.offset !== bytes) throw Error('Partial response');
      return job.buffer;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort',stop);
    }
  }

  function open(key, name, sealed) {
    return crypto.subtle.decrypt({
      name:'AES-GCM', iv:sealed.subarray(0,12),
      additionalData:aad.encode('stellar-quest/3/'+name), tagLength:128
    },key,sealed.subarray(12));
  }

  async function header(version, onRetry) {
    for (let attempt=0;attempt<3;attempt++) {
      try {
        const value=await receive(version+'/start.bin',0,null,{retry:attempt});
        if(value.length < 48 || value.length > 200000) throw Error('Invalid index');
        return value;
      } catch(error) {
        if(attempt===2) throw error;
        onRetry(attempt+1);
        await pause(450*(attempt+1));
      }
    }
  }

  function openStream(index,key,notify) {
    const groups=new Map();
    const assets=Object.create(null);
    const cssVars={'assets/stars.webp':'--sq-stars','assets/planet-covers.webp':'--sq-planets',
      'assets/pilot-covers.webp':'--sq-pilots'};
    const parallel=3;
    let current=[],running=0,sequence=0,script,css,timer;
    let lastData=Date.now(),lastPaint=0;
    // Only authenticated ciphertext goes into persistent cache. URL handles,
    // keys, and plaintext belong to this page and disappear on navigation.
    const cache=(async()=>{
      try {return await shortWait(caches.open('stellar-quest-packs-3'))}
      catch {return null}
    })();
    function publish(force=false) {
      if(!current.length || (!force && Date.now()-lastPaint<90))return;
      lastPaint=Date.now();
      const jobs=current.flatMap(group=>group.jobs);
      const received=jobs.reduce((sum,j)=>sum+j.progress,0);
      const total=jobs.reduce((sum,j)=>sum+j.size,0);
      notify({received,total,age:Math.floor((Date.now()-lastData)/1000),
        retry:jobs.some(j=>j.retry&&!j.done),paused:jobs.some(j=>j.failed),
        offline:navigator.onLine===false});
    }
    function observe(names) {
      current=names.map(name=>groups.get(name)).filter(Boolean);
      clearInterval(timer);
      lastData=Date.now();
      if(current.length){
        timer=setInterval(()=>publish(true),950);
        publish(true);
      }
      schedule();
    }
    async function block(group,job) {
      const ref='packs/'+job.digest+'.bin';
      const name=group.id+'/'+job.i;
      const disk=await cache;
      const address=url(ref);
      let cached;
      if(!job.retry&&disk) {
        try {
          const hit=await shortWait(disk.match(address));
          if(hit){
            const content=await shortWait(hit.arrayBuffer());
            if(content?.byteLength===job.size)cached=new Uint8Array(content);
          }
        }catch{}
      }
      const bytes=cached||await receive(ref,job.size,progress=>{
        job.progress=progress;lastData=Date.now();publish();
      },job,job.controller.signal);
      let data;
      try {data=await open(key,name,bytes)}
      catch(error){
        job.offset=job.progress=0;job.buffer=null;
        if(disk)disk.delete(address).catch(()=>{});
        throw error;
      }
      if(!cached&&disk) {
        try{disk.put(address,new Response(bytes)).catch(()=>{})}catch{}
      }
      job.progress=job.size;job.done=true;job.buffer=null;
      lastData=Date.now();
      group.parts[job.i]=data;
    }
    async function assemble(group) {
      let payload=new Blob(group.parts);
      group.parts=[];
      if(group.gzip) {
        const stream=payload.stream().pipeThrough(new DecompressionStream('gzip'));
        payload=await new Response(stream).blob();
      }
      const total=group.files.reduce((n,f)=>n+f.size,0);
      if(total!==payload.size)throw Error('Unexpected payload size');
      let offset=0;
      for(const file of group.files) {
        const part=payload.slice(offset,offset+file.size,file.type);
        offset+=file.size;
        if(file.file==='game.js')script=part;
        else if(file.file==='game.css')css=await part.text();
        else {
          const src=URL.createObjectURL(part);
          assets[file.file]=src;
          if(cssVars[file.file])document.documentElement.style.setProperty(cssVars[file.file],'url("'+src+'")');
        }
      }
      group.ready=true;
      group.resolve();
    }
    async function handle(group,job) {
      running++;
      job.controller=new AbortController();
      try {
        await block(group,job);
        if(group.jobs.every(j=>j.done)&&!group.assembling){
          group.assembling=true;
          try{await assemble(group)}catch(error){group.reject(error)}
        }
      } catch(error) {
        if(job.offset===job.size){job.offset=0;job.progress=0}
        if(++job.retry>=3 || navigator.onLine===false) {
          job.failed=true;
          if(group.optional){group.abandoned=true;groups.delete(group.name);group.reject(error)}
        } else {
          job.wait=true;
          setTimeout(()=>{job.wait=false;schedule()},400*job.retry);
        }
      } finally {
        job.controller=null;running--;publish(true);schedule();
      }
    }
    function schedule(){
      while(running<parallel){
        const order=[...groups.values()].filter(group=>!group.abandoned&&!group.ready)
          .sort((a,b)=>Number(current.includes(b))-Number(current.includes(a))||
                    a.rank-b.rank||a.ticket-b.ticket);
        let next;
        for(const group of order){
          const job=group.jobs.find(j=>!j.controller&&!j.done&&!j.wait&&!j.failed);
          if(job){next=[group,job];break}
        }
        if(!next)break;
        handle(...next);
      }
    }
    function need(name,optional=false) {
      if(groups.has(name))return groups.get(name).promise;
      const spec=index.groups[name];
      if(!spec)return Promise.reject(Error('Missing group '+name));
      const group={...spec,name,optional,ticket:sequence++,parts:[],
        rank:({code:0,home:0,pilots:1,crew:2,hangar:2,orbit:3,gallery:4,arcade:4})[name]??5,
        jobs:spec.blocks.map((b,i)=>({...b,i,retry:0,progress:0,offset:0}))};
      group.promise=new Promise((resolve,reject)=>{group.resolve=resolve;group.reject=reject});
      groups.set(name,group);
      queueMicrotask(schedule);
      return group.promise;
    }
    function resume() {
      lastData=Date.now();
      for(const group of groups.values())for(const job of group.jobs){
        if(job.failed){job.failed=false;job.retry=0}
      }
      schedule();publish(true);
    }
    window.addEventListener('online',resume);
    function entry(){
      const styles=css.replace(/url\(\s*["']?(assets\/[^"')\s]+)["']?\s*\)/g,(_,path)=>{
        if(cssVars[path])return 'var('+cssVars[path]+', none)';
        if(!assets[path])throw Error('Missing texture');
        return 'url("'+assets[path]+'")';
      });
      return {css:styles,script,assets};
    }
    return {need,observe,resume,entry,assets,ready:name=>!!groups.get(name)?.ready};
  }
  window.StellarTransfer={header,openStream,open};
})();
