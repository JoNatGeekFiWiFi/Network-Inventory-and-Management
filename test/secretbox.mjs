import { seal, open, loadBoxKey, defaultBoxPath } from '../lib/secretbox.js';
import { randomBytes } from 'node:crypto';
import { rmSync, existsSync, statSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m, c ? '' : (x ?? '')); };

const key = randomBytes(32);
const secret = 'G88kiT8k+$WiFi!';
const blob = seal(key, secret);
ok(blob !== secret && !blob.includes('WiFi'), 'the ciphertext does not contain the password');
ok(open(key, blob) === secret, 'round-trips exactly, including shell-hostile characters');
ok(open(key, seal(key, '')) === '', 'an empty secret round-trips');
ok(seal(key, secret) !== blob, 'a fresh IV is used each time, so identical passwords differ at rest');

// Tampering must FAIL rather than yield a different password that then gets sprayed at the fleet.
const raw = Buffer.from(blob, 'base64'); raw[raw.length - 1] ^= 0xff;
let threw = false; try { open(key, raw.toString('base64')); } catch { threw = true; }
ok(threw, 'a modified ciphertext is rejected, not silently decrypted into a different password');

let wrongKey = false;
try { open(randomBytes(32), blob); } catch { wrongKey = true; }
ok(wrongKey, 'the wrong key cannot decrypt');

// Key lifecycle: created once, 0600, and stable.
const dir = mkdtempSync(join(tmpdir(), 'box-'));
const p = defaultBoxPath(join(dir, 'data.db'));
ok(p.endsWith(join('ssh', 'netinv_secretbox.key')), 'key lives beside the database, outside it', p);
const k1 = loadBoxKey(p);
ok(k1.length === 32, 'a 32-byte key is generated on first use');
ok((statSync(p).mode & 0o777) === 0o600, 'and is not readable by other users');
ok(loadBoxKey(p).equals(k1), 'reloading returns the same key, so existing secrets stay readable');
rmSync(dir, { recursive: true, force: true });
ok(!existsSync(p), 'cleanup');

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
