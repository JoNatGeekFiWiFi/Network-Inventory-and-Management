// At-rest encryption for the fleet credential list.
//
// WHY THIS EXISTS
// ---------------
// The discovery credential list holds the passwords that open every router we own. Stored as
// plaintext, they would leak wholesale through anything that copies the SQLite file — a nightly
// backup, a support dump, a test fixture, a snapshot of the volume. The database is designed to be
// copied around; a fleet master password must not ride along with it.
//
// The key therefore lives in a file NEXT TO the database, never in it, exactly like the management
// SSH private key (lib/mgmtkey.js). Backups of data.db are then useless on their own.
//
// AES-256-GCM rather than plain CBC because it is authenticated: a tampered ciphertext fails to
// decrypt instead of silently yielding a different password that would then be sprayed at every
// router in the fleet.
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { dirname, join } from 'node:path';

export function defaultBoxPath(dbPath) {
  return join(dirname(dbPath || './data.db'), 'ssh', 'netinv_secretbox.key');
}

/** Load the 32-byte key, creating it on first use. Never returns the key to a caller that logs. */
export function loadBoxKey(path) {
  if (existsSync(path)) {
    const k = readFileSync(path);
    if (k.length !== 32) throw new Error('secretbox key is not 32 bytes: ' + path);
    return k;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const k = randomBytes(32);
  writeFileSync(path, k, { mode: 0o600 });
  chmodSync(path, 0o600);
  return k;
}

/** Encrypt to a single base64 blob: iv | tag | ciphertext. */
export function seal(key, plaintext) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(String(plaintext ?? ''), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

/** Decrypt a blob from seal(). Throws on tampering; callers must treat that as "credential unusable". */
export function open(key, blob) {
  const buf = Buffer.from(String(blob || ''), 'base64');
  // 12-byte IV + 16-byte auth tag, and an empty plaintext adds nothing: 28 is the real floor.
  if (buf.length < 28) throw new Error('sealed value is too short');
  const iv = buf.subarray(0, 12), tag = buf.subarray(12, 28), enc = buf.subarray(28);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}
