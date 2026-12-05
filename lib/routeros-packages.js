// RouterOS package fetcher: keeps the platform's .npk library in step with what is actually in
// inventory, taken from MikroTik's own stable release channel.
//
// Why this exists: the netinstall entry installs whatever `.npk` set we hand it, so the bench is
// only as trustworthy as the files in `packages/`. Hand-uploading those means they quietly drift
// from the version MikroTik publishes, and nobody notices until a router comes back on an odd
// build. This fetches, verifies and records them, and refuses to record a file it could not
// checksum.
//
// The two rules it will not break:
//   * A package is only stored after its SHA-256 matches MikroTik's published `.sha256`. An
//     unverified binary is not something we flash a fleet with.
//   * A device that is archived is not counted when deciding what to fetch — the fleet list is
//     the same `archived_at IS NULL` set the rest of the platform uses.
//
// MikroTik publishes the current stable version at a plain-text channel endpoint, and each file
// next to it as `<file>.sha256` (verified 2026-12-05):
//   https://upgrade.mikrotik.com/routeros/NEWESTa7.stable          -> "7.25.2 1795173070"
//   https://download.mikrotik.com/routeros/<ver>/<file>            -> the .npk
//   https://download.mikrotik.com/routeros/<ver>/<file>.sha256     -> "<hex>  <file>"

import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync, createReadStream } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

export const CHANNEL_URL = 'https://upgrade.mikrotik.com/routeros/NEWESTa7.stable';
export const DOWNLOAD_BASE = 'https://download.mikrotik.com/routeros';

// Channels MikroTik publishes. We default to `stable`: long-term lags security fixes and testing
// is a beta channel, so neither is a default for a fleet we are accountable for.
export const CHANNELS = [
  { id: 'stable', url: 'https://upgrade.mikrotik.com/routeros/NEWESTa7.stable' },
  { id: 'long-term', url: 'https://upgrade.mikrotik.com/routeros/NEWESTa7.long-term' },
  { id: 'testing', url: 'https://upgrade.mikrotik.com/routeros/NEWESTa7.testing' }
];

// MikroTik's architecture suffix in filenames. x86/CHR has none.
export const ARCH_SUFFIX = {
  arm64: 'arm64', arm: 'arm', mipsbe: 'mipsbe', mmips: 'mmips', tile: 'tile', smips: 'smips', x86: '', ppc: 'ppc'
};

/**
 * Model → architecture. Kept as a table rather than inferred, because the alternative is guessing
 * from a product name and getting it wrong on exactly the units we cannot afford to get wrong.
 * Every entry is confirmed against the model's own MikroTik product page (Architecture field).
 * 2026-12-05: all five MikroTik models in inventory are ARM 64bit.
 */
export const MODEL_ARCH = {
  'CCR2004': 'arm64',              // CCR2004-16G-2S+ : ARM 64bit, AL3240
  'CCR2004-16G-2S+': 'arm64',
  'CCR2004-1G-12S+2XS': 'arm64',
  'hAP ax2': 'arm64',              // ARM 64bit, IPQ-6010
  'hAP ax3': 'arm64',              // ARM 64bit, IPQ-6010
  'RB5009': 'arm64',               // RB5009UG+S+IN : ARM 64bit, 88F7040
  'RB5009UG+S+IN': 'arm64',
  'Chateau 5G ax': 'arm64'         // ARM 64bit, IPQ
};

/** Where extra (non-routeros) packages live for a version+arch. */
export const bundleName = (arch, version) => `all_packages-${arch}-${version}.zip`;
// x86/CHR packages carry no architecture suffix at all, so the separator is conditional — a
// builder that always inserts one produces `routeros-7.25.2-.npk`, which 404s.
export const pkgName = (name, arch, version) => arch ? `${name}-${version}-${arch}.npk` : `${name}-${version}.npk`;

/** The architecture a model needs, or null when we do not know it. */
export function archForModel(model) {
  if (!model) return null;
  const key = String(model).trim();
  if (MODEL_ARCH[key]) return MODEL_ARCH[key];
  // Fall back to a prefix match ("CCR2004-16G-2S+PC" → "CCR2004-16G-2S+").
  const hit = Object.keys(MODEL_ARCH).sort((a, b) => b.length - a.length).find(k => key.toUpperCase().startsWith(k.toUpperCase()));
  return hit ? MODEL_ARCH[hit] : null;
}

/** Parse "7.25.2 1795173070" into { version, timestamp }. */
export function parseChannel(body) {
  const m = String(body || '').trim().match(/^(\S+)\s+(\d+)/);
  if (!m) return null;
  const ts = Number(m[2]);
  return { version: m[1], timestamp: ts, released: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString() : null };
}

/** Parse "<hex>  <file>" into a bare lowercase hex digest. */
export function parseSha256(body) {
  const m = String(body || '').trim().match(/^([a-f0-9]{64})/i);
  return m ? m[1].toLowerCase() : null;
}

// ---- network ---------------------------------------------------------------------------------

async function httpGet(url, { method = 'GET', timeoutMs = 30000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method, signal: ctrl.signal, redirect: 'follow' });
    return r;
  } finally { clearTimeout(timer); }
}

/** The version MikroTik currently publishes for a channel. */
export async function latestVersion(channel = 'stable') {
  const c = CHANNELS.find(x => x.id === channel) || CHANNELS[0];
  const r = await httpGet(c.url, { timeoutMs: 20000 });
  if (!r.ok) throw Object.assign(new Error(`MikroTik channel ${c.id} returned ${r.status}`), { status: 502 });
  const parsed = parseChannel(await r.text());
  if (!parsed) throw Object.assign(new Error(`Could not read the ${c.id} channel response`), { status: 502 });
  return { channel: c.id, ...parsed };
}

/** HEAD a file to get its size and whether it exists. */
export async function probe(url) {
  try {
    const r = await httpGet(url, { method: 'HEAD', timeoutMs: 20000 });
    if (!r.ok) return { ok: false, status: r.status };
    return { ok: true, status: r.status, size: Number(r.headers.get('content-length') || 0) || null,
      lastModified: r.headers.get('last-modified') || null };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * Download `url` to `destPath`, but only keep it if it hashes to `expectedSha256`.
 * Writes to a .part file and renames on success, so a interrupted run never leaves a
 * half-file that looks like a package. Returns { ok, bytes, sha256 }.
 */
export async function downloadVerified(url, destPath, expectedSha256, { onProgress = null, timeoutMs = 600000 } = {}) {
  if (!/^[a-f0-9]{64}$/i.test(String(expectedSha256 || ''))) return { ok: false, error: 'No published checksum — refusing to store an unverified package' };
  const want = expectedSha256.toLowerCase();
  const part = destPath + '.part';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await httpGet(url, { timeoutMs });
    if (!r.ok) return { ok: false, error: `MikroTik returned ${r.status}` };
    const total = Number(r.headers.get('content-length') || 0) || null;
    const hash = createHash('sha256');
    let seen = 0;
    const body = Readable.fromWeb(r.body);
    body.on('data', c => { hash.update(c); seen += c.length; if (onProgress) onProgress(seen, total); });
    await pipeline(body, createWriteStream(part));
    const got = hash.digest('hex');
    if (got !== want) {
      try { unlinkSync(part); } catch {}
      return { ok: false, error: `Checksum mismatch (MikroTik publishes ${want.slice(0, 12)}…, we downloaded ${got.slice(0, 12)}…)` };
    }
    renameSync(part, destPath);
    return { ok: true, bytes: seen, sha256: got };
  } catch (e) {
    try { unlinkSync(part); } catch {}
    return { ok: false, error: e.name === 'AbortError' ? 'Timed out' : e.message };
  } finally { clearTimeout(timer); }
}

/** Fetch a file's published checksum, or null when MikroTik does not publish one. */
export async function publishedSha256(url) {
  try {
    const r = await httpGet(url + '.sha256', { timeoutMs: 20000 });
    if (!r.ok) return null;
    return parseSha256(await r.text());
  } catch { return null; }
}

// ---- what the fleet needs ---------------------------------------------------------------------

/**
 * Group the live MikroTik fleet into the architectures and driver packages we must be able to
 * install. `devices` are rows already filtered to non-archived; this function does not filter
 * again so the caller's rule stays the single source of truth.
 *
 * Returns { arches: [...], unknown: [{ id, name, model }], byArch: { arch: { models, drivers } } }
 */
export function fleetRequirements(devices, packagesFor) {
  const byArch = {};
  const unknown = [];
  for (const d of devices || []) {
    const arch = archForModel(d.model);
    if (!arch) { unknown.push({ id: d.id, name: d.name, model: d.model || null }); continue; }
    if (!byArch[arch]) byArch[arch] = { models: new Set(), drivers: new Set() };
    byArch[arch].models.add(d.model);
    // Which extra package carries the radios for this model. Getting this wrong is the difference
    // between a default config that can set up WiFi and one that silently cannot.
    for (const name of packagesFor(d)) byArch[arch].drivers.add(name);
  }
  return {
    arches: Object.keys(byArch).sort(),
    unknown,
    byArch: Object.fromEntries(Object.entries(byArch).map(([a, v]) =>
      [a, { models: [...v.models].sort(), drivers: [...v.drivers].sort() }]))
  };
}

/**
 * Which extra packages a model needs beyond `routeros`.
 *
 * 802.11ax/be hardware needs `wifi-qcom` / `wifi-qcom-be`; pre-ax WiFi uses `wireless`;
 * non-wireless routers and switches need no driver package at all. Cellular-only features we do
 * not use come from `iot`, which we do not install by default.
 */
export function driverPackagesFor({ has_wifi, has_cellular, model }) {
  const out = [];
  const m = String(model || '');
  if (has_wifi) {
    // ax/be names, else the legacy wireless package.
    if (/ax|be\b/i.test(m)) out.push('wifi-qcom');
    else out.push('wireless');
  }
  // Chateau/LtAP-class devices expose the modem through the base system on 7.x; no extra package.
  void has_cellular;
  return out;
}

export { existsSync, mkdirSync, statSync, writeFileSync, createReadStream, join };
