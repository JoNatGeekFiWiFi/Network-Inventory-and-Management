// Pass the Finance Books data directory. Only matching fields enter the private index.
import fs from 'node:fs';
import { projectLines } from '../lib/carrier-observation.js';
import { join } from 'node:path';
const read = n => JSON.parse(fs.readFileSync(join(process.argv[2],n+'.json'),'utf8'));
const rows = projectLines(read('circuits'),read('hardware'));
const dir = new URL('../private/',import.meta.url);
fs.mkdirSync(dir,{recursive:true,mode:0o700});
const tmp=new URL('carrier-lines.'+process.pid+'.tmp',dir);
fs.writeFileSync(tmp,JSON.stringify(rows),{mode:0o600,flag:'wx'});
fs.renameSync(tmp,new URL('carrier-lines.json',dir));
