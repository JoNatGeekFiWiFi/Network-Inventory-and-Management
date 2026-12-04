import assert from 'node:assert/strict';
import {blocklistWorker} from '../lib/blocklist-worker.js';
let release;const seen=[],warnings=[];
const tick=blocklistWorker({eligible:()=>[1,2,3,4],lookup:id=>id===4?null:{id},warn:id=>warnings.push(id),sync:async({id})=>{seen.push(id);if(id===1)await new Promise(r=>release=r);if(id===2)throw Error();return {pending:id===3}}});
const a=tick(1);await new Promise(setImmediate);await tick(2);assert.deepEqual(seen,[1,2,3]);assert.deepEqual(warnings,[2]);release();await a;await tick(60003);assert.deepEqual(seen,[1,2,3,3]);await tick(120002);assert.ok(seen.filter(x=>x===2).length===2);assert.ok(!seen.includes(4));console.log('Isolation, retry, partial batch and eligibility checks passed');console.log('RESULT: 6 passed, 0 failed');
