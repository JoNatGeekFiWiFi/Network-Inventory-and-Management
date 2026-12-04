import assert from 'node:assert/strict';
import {createDriver} from '../lib/drivers/openwrt.js';
for (const failure of ['none','changes','add','confirm','missing','shadowed','membership','unreadable','unchanged']) {
  const calls=[]; let logins=0;
  const sid='1'.repeat(32);
  const fetchImpl=async (_,opts)=>{
    const [token,obj,method,p]=JSON.parse(opts.body).params;
    const response=x=>({text:async()=>JSON.stringify(x)});
    if(obj==='session'){ logins++; return response({result:[0,{ubus_rpc_session:sid}]}); }
    assert.equal(token,sid); calls.push(method);
    if(method===failure) return response({error:{code:-32002}});
    if(obj==='file'){
      if(failure==='unreadable') return response({result:[6]});
      const rules=['-P INPUT ACCEPT',...(failure==='shadowed'?['-A INPUT -j ACCEPT']:[]),
        ...(['missing','unchanged'].includes(failure)?[]:['tcp','udp'].map(p=>'-A INPUT -p '+p+' -m set --match-set netinv_blocklist src -j DROP'))];
      return response({result:[0,{code:0, stdout:p.command==='iptables'?rules.join('\n'):
        'create netinv_blocklist hash:net family inet\nadd netinv_blocklist '+(failure==='membership'?'192.0.2.8':'192.0.2.9')}]});
    }
    if(method==='get' && failure==='unchanged') return response({result:[0,{values:{netinv_blocklist:{entry:['192.0.2.9']},netinv_blocklist_drop:{}}}]});
    if(method==='apply') assert.equal(p.rollback,true);
    return response({result:[0,method==='changes'?{changes:{}}:method==='get'?{values:{}}:{}]});
  };
  const d=createDriver({mgmt_address:'router.test',mgmt_transport:'http'},{fetchImpl});
  const result=await d.pushBlocklist(['192.0.2.9']);
  assert.equal(logins,1); assert.equal(result.ok,failure==='none');
  if(failure==='none') assert.deepEqual(calls.slice(-4),['apply','exec','exec','confirm']);
  if(failure==='changes') assert.deepEqual(calls,['get','changes']);
  if(failure==='add') assert.deepEqual(calls,['get','changes','add','revert']);
  if(failure==='confirm') assert.equal(result.rolledBack,'unknown');
  if(['missing','shadowed','membership','unreadable','unchanged'].includes(failure)){
    assert.equal(result.stage,'verify'); assert(!calls.includes('confirm')); assert.equal(calls.includes('apply'), failure!=='unchanged');
  }
  console.log('PASS pinned session:',failure);
}
