import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createDriver} from '../lib/drivers/openwrt.js';
import {BLOCKLIST_VERIFY,blocklistFile,blocklistScript} from '../lib/drivers/openwrt-write.js';
import {fw3Rules} from './fixtures/fw3-rules.mjs';
BLOCKLIST_VERIFY.windowMs=300; BLOCKLIST_VERIFY.stepMs=50; BLOCKLIST_VERIFY.reloadAfterMs=100;
let passed=0;
for (const failure of ['none','changes','add','confirm','missing','shadowed','membership','unreadable','unchanged','notrigger','nosetmatch','late','needsreload']) {
  const calls=[]; let logins=0; let lateReads=0; let reloads=0; const files={};
  const sid='1'.repeat(32);
  const fetchImpl=async (_,opts)=>{
    const [token,obj,method,p]=JSON.parse(opts.body).params;
    const response=x=>({text:async()=>JSON.stringify(x)});
    if(obj==='session'){ logins++; return response({result:[0,{ubus_rpc_session:sid}]}); }
    assert.equal(token,sid); calls.push(method);
    if(method===failure) return response({error:{code:-32002}});
    if(obj==='service'&&!p.verbose) return response({result:[0,{firewall:{}}]});
    if(obj==='service') return response({result:[0,failure==='notrigger'?{firewall:{triggers:[]}}:
      {firewall:{triggers:[['config.change',['if',['eq','package','firewall'],['run_script','/etc/init.d/firewall','reload']],1000]]}}]});
    if(obj==='file'&&method==='write'){ files[p.path]=p.data; return response({result:[0,{}]}); }
    if(obj==='file'){
      if(p.command==='iptables'&&p.params[0]==='-m') return response({result:[0,{code:failure==='nosetmatch'?2:0,stdout:''}]});
      if(p.command==='ipset'&&p.params[0]==='list') return response({result:[0,{code:0,stdout:''}]});
      if(p.command==='mkdir') return response({result:[0,{code:0,stdout:''}]});
      if(p.command==='sha256sum') return response({result:[0,{code:0,stdout:createHash('sha256').update(files[p.params[0]]||'').digest('hex')+'  '+p.params[0]}]});
      if(p.command==='/etc/init.d/firewall'){ reloads++; return response({result:[0,{code:0,stdout:''}]}); }
      if(failure==='needsreload'&&p.command==='iptables'&&!reloads) return response({result:[0,{code:0,stdout:fw3Rules({drops:false})}]});
      if(failure==='unreadable') return response({result:[6]});
      if(failure==='late'&&p.command==='iptables'&&++lateReads<3) return response({result:[0,{code:0,stdout:'-P INPUT ACCEPT'}]});
      const rules=[fw3Rules({drops:!['missing','unchanged'].includes(failure),shadow:failure==='shadowed'?'-A INPUT -j ACCEPT':null})];
      return response({result:[0,{code:0, stdout:p.command==='iptables'?rules.join('\n'):
        'create netinv_blocklist hash:net family inet\nadd netinv_blocklist '+(failure==='membership'?'192.0.2.8':'192.0.2.9')}]});
    }
    if(method==='get' && failure==='unchanged') return response({result:[0,{values:{netinv_blocklist:{storage:'hash'},netinv_blocklist_load:{type:'script',path:blocklistScript(['192.0.2.9']),reload:'1'},netinv_blocklist_drop:{src:'wan'}}}]});
    if(method==='apply') assert.equal(p.rollback,true);
    return response({result:[0,method==='changes'?{changes:{}}:method==='get'?{values:{}}:{}]});
  };
  const d=createDriver({mgmt_address:'router.test',mgmt_transport:'http'},{fetchImpl});
  const result=await d.pushBlocklist(['192.0.2.9']);
  assert.equal(logins,1); assert.equal(result.ok,['none','late','needsreload'].includes(failure), failure+': '+JSON.stringify(result));
  if(failure==='none') assert.deepEqual(calls.slice(-4),['apply','exec','exec','confirm']);
  if(failure==='late') assert.equal(lateReads,3);
  if(failure==='needsreload') assert.equal(reloads,1,'exactly one firewall reload retry');
  if(['none','late'].includes(failure)) assert.equal(reloads,0,'no extra reload when the rule loads on its own');
  if(failure==='missing') assert.equal(reloads,1,'one retry, then refuse');
  if(['notrigger','nosetmatch'].includes(failure)){ assert.equal(result.stage,'preflight'); assert(!calls.includes('add')&&!calls.includes('apply')); }
  if(failure==='changes') assert.deepEqual(calls.filter(c=>c!=='list'&&c!=='exec'&&c!=='write'),['get','changes']);
  if(failure==='add') assert.deepEqual(calls.filter(c=>c!=='list'&&c!=='exec'&&c!=='write'),['get','changes','add','revert']);
  if(failure==='confirm') assert.equal(result.rolledBack,'unknown');
  if(['missing','shadowed','membership','unreadable','unchanged'].includes(failure)){
    assert.equal(result.stage,'verify'); assert(!calls.includes('confirm')); assert.equal(calls.includes('apply'), failure!=='unchanged');
  }
  console.log('PASS pinned session:',failure); passed++;
}
console.log(`RESULT: ${passed} passed, 0 failed`);
