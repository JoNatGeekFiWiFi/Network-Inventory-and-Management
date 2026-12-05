// Fetch the RouterOS .npk set for the models we actually hold, from MikroTik's stable channel.
//
//   node tools/fetch-routeros-packages.mjs                 # what the live inventory needs
//   node tools/fetch-routeros-packages.mjs --all-arches    # every arch we know a suffix for
//   node tools/fetch-routeros-packages.mjs --dry-run       # show the plan, download nothing
//   node tools/fetch-routeros-packages.mjs --channel long-term
//
// It downloads into PACKAGES_DIR, verifies each file against MikroTik's published .sha256, and
// records it in the `packages` table so the netinstall entry and the phone-home restore both see
// it. Re-running is cheap: a file already present with the right checksum is not downloaded again.
//
// Nothing here talks to a router. It only fills the platform's package library.

import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, statSync, mkdirSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  latestVersion, probe, publishedSha256, downloadVerified, parseSha256,
  fleetRequirements, driverPackagesFor, archForModel, ARCH_SUFFIX, pkgName, DOWNLOAD_BASE
} from '../lib/routeros-packages.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || join(ROOT, 'data.db');
const PACKAGES_DIR = process.env.PACKAGES_DIR || join(dirname(DB_PATH), 'packages');
mkdirSync(PACKAGES_DIR, { recursive: true });

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f, d) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const DRY = has('--dry-run');
const ALL = has('--all-arches');
const CHANNEL = val('--channel', 'stable');

const db = new DatabaseSync(DB_PATH);

const sha256File = (path) => new Promise((resolve, reject) => {
  const h = createHash('sha256');
  createReadStream(path).on('data', c => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});

const human = (n) => n == null ? '?' : n > 1048576 ? (n / 1048576).toFixed(1) + ' MiB' : Math.round(n / 1024) + ' KiB';

async function main() {
  // ---- what the fleet needs ----
  // Same archived rule as everywhere else: a device that has left the field is not a reason to
  // hold a package on disk.
  const devices = db.prepare(`
    SELECT d.id, d.name, d.platform, m.model, m.manufacturer, m.has_wifi, m.has_cellular
    FROM devices d LEFT JOIN device_models m ON m.id = d.model_id
    WHERE d.archived_at IS NULL
      AND COALESCE(d.platform,'routeros') = 'routeros'
      AND LOWER(COALESCE(m.manufacturer,'')) = 'mikrotik'
  `).all();

  const req = fleetRequirements(devices, (d) => driverPackagesFor({ has_wifi: d.has_wifi, has_cellular: d.has_cellular, model: d.model }));

  console.log(`MikroTik devices in inventory: ${devices.length}`);
  for (const d of devices) console.log(`  ${String(d.id).padStart(3)}  ${(d.model || '?').padEnd(24)} ${archForModel(d.model) || 'UNKNOWN ARCH'}  ${d.name}`);
  if (req.unknown.length) {
    console.log('\n  No architecture on record for (add these to MODEL_ARCH):');
    for (const u of req.unknown) console.log(`    ${u.name} (model "${u.model || '?'}") — add it to MODEL_ARCH in lib/routeros-packages.js`);
  }

  let arches = req.arches;
  if (ALL) arches = Object.keys(ARCH_SUFFIX).sort();
  if (!arches.length) { console.log('\nNothing to fetch: no MikroTik model in inventory has a known architecture.'); return 1; }

  // ---- what MikroTik publishes ----
  const latest = await latestVersion(CHANNEL);
  console.log(`\nMikroTik ${latest.channel} channel: ${latest.version}${latest.released ? ' (published ' + latest.released.slice(0, 10) + ')' : ''}`);

  // ---- the plan ----
  const wanted = [];
  for (const arch of arches) {
    wanted.push({ name: 'routeros', arch, file: pkgName('routeros', ARCH_SUFFIX[arch], latest.version) });
    const drivers = req.byArch[arch] ? req.byArch[arch].drivers : [];
    const extra = drivers.length ? drivers : (ALL ? ['wifi-qcom'] : []);
    for (const drv of extra) wanted.push({ name: drv, arch, file: pkgName(drv, ARCH_SUFFIX[arch], latest.version) });
  }

  console.log('\nPlan:');
  for (const w of wanted) console.log(`  ${w.arch.padEnd(6)} ${w.name.padEnd(12)} ${w.file}`);
  if (DRY) { console.log('\n(dry run — nothing downloaded)'); return 0; }

  // ---- fetch ----
  let ok = 0, skipped = 0, failed = 0;
  const up = db.prepare(`INSERT INTO packages (name, filename, arch, version, size, stored_name, notes)
                         VALUES (?,?,?,?,?,?,?)`);
  const find = db.prepare('SELECT id, stored_name FROM packages WHERE filename=? AND version=?');

  for (const w of wanted) {
    const url = `${DOWNLOAD_BASE}/${latest.version}/${w.file}`;
    const dest = join(PACKAGES_DIR, w.file);

    const head = await probe(url);
    if (!head.ok) {
      console.log(`  FAIL ${w.file}: MikroTik does not publish it for this architecture (${head.status || head.error})`);
      failed++; continue;
    }

    const sum = await publishedSha256(url);
    if (!sum) {
      console.log(`  FAIL ${w.file}: no published checksum — refusing to store it`);
      failed++; continue;
    }

    // Already have it, and it still hashes correctly?
    if (existsSync(dest) && statSync(dest).size === head.size) {
      const have = await sha256File(dest);
      if (have === sum) {
        const row = find.get(w.file, latest.version);
        if (!row) up.run(w.name, w.file, w.arch, latest.version, head.size, w.file, `fetched ${new Date().toISOString().slice(0, 10)} channel=${latest.channel}`);
        console.log(`  ok   ${w.file} (already present, checksum matches)`);
        skipped++; continue;
      }
      console.log(`  note ${w.file}: on disk but the checksum differs — downloading again`);
    }

    console.log(`  get  ${w.file} (${human(head.size)})…`);
    let last = 0;
    const r = await downloadVerified(url, dest, sum, {
      onProgress: (seen, total) => {
        if (total && seen - last > total / 8) { last = seen; process.stdout.write(`       ${Math.round(seen / total * 100)}%\r`); }
      }
    });
    if (!r.ok) { console.log(`  FAIL ${w.file}: ${r.error}`); failed++; continue; }

    const row = find.get(w.file, latest.version);
    if (row) db.prepare('UPDATE packages SET size=?, stored_name=? WHERE id=?').run(r.bytes, w.file, row.id);
    else up.run(w.name, w.file, w.arch, latest.version, r.bytes, w.file, `fetched ${new Date().toISOString().slice(0, 10)} channel=${latest.channel}`);
    console.log(`  ok   ${w.file} — sha256 verified`);
    ok++;
  }

  console.log(`\n${ok} downloaded, ${skipped} already present, ${failed} failed.`);
  console.log(`Library: ${PACKAGES_DIR}`);
  console.log(`Version: ${latest.version} (${latest.channel}) · arches: ${arches.join(', ')}`);
  return failed ? 2 : 0;
}

main().then(c => process.exit(c || 0)).catch(e => { console.error(e.message || e); process.exit(1); });
