// The management server's own SSH key: the "root access to all of the hardware" fallback.
//
// WHY A KEY AND NOT JUST ANOTHER PASSWORD
// A password lives in one place on the router (/etc/shadow, or RouterOS's user table) and anything
// that touches that place — the vendor GUI, a reset, a technician — can change it under us. The key's
// public half is installed in a different place (dropbear's authorized_keys) by the ROM bootstrap and
// again by every stage-2 config, so it survives a factory reset and works when no password does.
//
// WHERE THE PRIVATE HALF LIVES
// In a file next to the database, mode 600, never in the database and never in git. The database is
// copied around (backups, test fixtures, support dumps); a private key that rides along with it is a
// private key that ends up somewhere it should not. The public half IS stored as a setting, because
// generators and the settings page need it and it is not a secret.

import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Default location: <db dir>/ssh/netinv_mgmt_ed25519. */
export function defaultKeyPath(dbPath) {
  return join(dirname(dbPath || './data.db'), 'ssh', 'netinv_mgmt_ed25519');
}

const PUB_RE = /^ssh-ed25519 [A-Za-z0-9+/=]{60,100}( [^\r\n]{0,80})?$/;
/** Is this a single, well-formed ed25519 public key line? Anything else must not reach a router. */
export const isPublicKey = (s) => typeof s === 'string' && PUB_RE.test(s.trim());

/** Load the key pair from disk. Returns null when there is none yet. */
export function loadKey(path) {
  if (!existsSync(path) || !existsSync(path + '.pub')) return null;
  const privateKey = readFileSync(path, 'utf8');
  const publicKey = readFileSync(path + '.pub', 'utf8').trim();
  if (!isPublicKey(publicKey)) return null;
  return { privateKey, publicKey, path };
}

/**
 * Generate a new ed25519 pair, replacing any existing one (the old pair is kept as .previous so a
 * mistaken regeneration can be undone by hand while routers still carry the old public key).
 */
export async function generateKey(path, comment = 'netinv-management') {
  const mod = await import('ssh2');
  const utils = mod.utils || (mod.default && mod.default.utils);
  const kp = utils.generateKeyPairSync('ed25519', { comment });
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (existsSync(path)) {
    renameSync(path, path + '.previous');
    if (existsSync(path + '.pub')) renameSync(path + '.pub', path + '.pub.previous');
  }
  writeFileSync(path, kp.private, { mode: 0o600 });
  chmodSync(path, 0o600);
  writeFileSync(path + '.pub', kp.public.trim() + '\n', { mode: 0o644 });
  return { privateKey: kp.private, publicKey: kp.public.trim(), path };
}
