#!/usr/bin/env node
// Generate the OpenWrt ROM bootstrap (99-netinv) from the platform's own settings.
//
// Until now the bootstrap baked into each image was produced by an ad-hoc `node -e` call, so nothing
// recorded which settings went into which image. This reads the live settings READ-ONLY and writes
// the file build-image.sh consumes.
//
//   node tools/gen-bootstrap.mjs [out]          default out: /opt/netinv/build/99-netinv
//   DB_PATH=/path/to/data.db                     which database to read settings from
//
// The output contains the provisioning token, so it is written mode 600 and must not be committed.

import { DatabaseSync } from 'node:sqlite';
import { writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { bootstrapScript } from '../lib/defaultconfig/bootstrap.js';
import { isPublicKey } from '../lib/mgmtkey.js';

const out = process.argv[2] || '/opt/netinv/build/99-netinv';
const dbPath = process.env.DB_PATH || join(process.cwd(), 'data.db');
const db = new DatabaseSync(dbPath, { readOnly: true });
const get = (k) => { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? String(r.value || '').trim() : ''; };

const baseUrl = get('public_base_url');
const token = get('provision_token');
const pub = get('mgmt_ssh_pubkey');
if (!baseUrl || !token) { console.error('FATAL: public_base_url and provision_token must be set'); process.exit(1); }
if (!pub) console.warn('WARNING: no management SSH key yet (Settings > Zero-touch provisioning > Generate). The image will have no key fallback.');
if (pub && !isPublicKey(pub)) { console.error('FATAL: mgmt_ssh_pubkey is not an ed25519 public key'); process.exit(1); }

const text = bootstrapScript({ baseUrl, token, sshPubKeys: pub ? [pub] : [] });
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, text, { mode: 0o600 });
chmodSync(out, 0o600);
console.log(`wrote ${out} (${text.length} bytes)`);
console.log(`sha256 ${createHash('sha256').update(text).digest('hex')}`);
console.log(`management key: ${pub ? pub.split(' ').slice(0, 2).join(' ').slice(0, 40) + '…' : 'NONE'}`);
