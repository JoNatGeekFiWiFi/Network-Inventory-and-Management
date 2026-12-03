// Run with node --test test/undo-costs.mjs. No production data or external services.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import register from '../domains/importwiz.js';

test('undo restores all 43 account and 12 subaccount costs', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE accounts(id INTEGER PRIMARY KEY, monthly_cost REAL);
    CREATE TABLE account_subaccounts(id INTEGER PRIMARY KEY, monthly_cost REAL);
    CREATE TABLE import_batches(id INTEGER PRIMARY KEY,status TEXT,undone_at TEXT);
    CREATE TABLE import_records(id INTEGER PRIMARY KEY,batch_id INTEGER,entity TEXT,entity_id INTEGER,action TEXT,before_json TEXT);
    INSERT INTO import_batches VALUES(3,'committed',NULL)`);
  for (const [entity, table, count] of [['account','accounts',43],['subaccount','account_subaccounts',12]]) {
    for (let id=1; id<=count; id++) {
      db.prepare('INSERT INTO '+table+' VALUES (?,99)').run(id);
      db.prepare("INSERT INTO import_records(batch_id,entity,entity_id,action,before_json) VALUES(3,?,?,'updated',?)")
        .run(entity,id,JSON.stringify({monthly_cost:id===1?0:null}));
    }
  }
  const app=express();
  register(app,{db,requireNoc:(_req,_res,next)=>next(),audit:()=>{}});
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>server.close());
  const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/imports/3/undo',{method:'POST'});
  assert.equal(res.status,200);
  assert.equal((await res.json()).restored,55);
  for (const table of ['accounts','account_subaccounts']) {
    assert.equal(db.prepare('SELECT count(*) n FROM '+table+' WHERE monthly_cost IS NOT NULL').get().n,1);
    assert.equal(db.prepare('SELECT monthly_cost FROM '+table+' WHERE id=1').get().monthly_cost,0);
  }
});
