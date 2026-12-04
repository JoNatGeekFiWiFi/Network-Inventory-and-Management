// Keep only IDs while waiting: eligibility and credentials must be read at dispatch.
export function blocklistWorker({eligible, lookup, sync, warn, parallel=2}) {
  const busy=new Set(), due=new Map();
  return function tick(now=Date.now()) {
    const ids=eligible(), active=new Set(ids);
    for(const id of due.keys()) if(!active.has(id)) due.delete(id);
    const work=[];
    for(const id of ids.sort((a,b)=>(due.get(a)||0)-(due.get(b)||0))) {
      if(busy.size>=parallel) break;
      if(busy.has(id)||(due.get(id)||0)>now) continue;
      const d=lookup(id); if(!d) continue;
      busy.add(id);
      work.push(Promise.resolve().then(()=>sync(d)).then(r=>{
        if(r.error) throw Error(r.error);
        due.set(id,now+(r.pending?60000:600000));
      }).catch(()=>{ due.set(id,now+120000);warn(id); }).finally(()=>busy.delete(id)));
    }
    return Promise.all(work);
  };
}
