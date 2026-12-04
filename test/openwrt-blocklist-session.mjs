import assert from 'node:assert/strict';
import {createDriver} from '../lib/drivers/openwrt.js';
for (const failure of ['none','changes','add','confirm']) {
  const calls=[]; let logins=0;
  const sid='1'.repeat(32);
  const fetchImpl=async (_,opts)=>{
    const [token,obj,method,p]=JSON.parse(opts.body).params;
    const response=x=>({text:async()=>JSON.stringify(x)});
    if(obj==='session'){ logins++; return response({result:[0,{ubus_rpc_session:sid}]}); }
    assert.equal(token,sid); calls.push(method);
    if(method===failure) return response({error:{code:-32002}});
    if(method==='apply') assert.equal(p.rollback,true);
    return response({result:[0,method==='changes'?{changes:{}}:method==='get'?{values:{}}:{}]});
  };
  const d=createDriver({mgmt_address:'router.test',mgmt_transport:'http'},{fetchImpl});
  const result=await d.pushBlocklist(['192.0.2.9']);
  assert.equal(logins,1); assert.equal(result.ok,failure==='none');
  if(failure==='none') assert.deepEqual(calls.slice(-3),['apply','board','confirm']);
  if(failure==='changes') assert.deepEqual(calls,['get','changes']);
  if(failure==='add') assert.deepEqual(calls,['get','changes','add','revert']);
  if(failure==='confirm') assert.equal(result.rolledBack,'unknown');
  console.log('PASS pinned session:',failure);
}
