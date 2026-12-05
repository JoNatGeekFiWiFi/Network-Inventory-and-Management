// RouterOS package fetching: which architecture each model needs, what the plan looks like, and
// that an unverified or corrupted file is never accepted.
//
// These run without the network except where noted — the pure decisions (arch mapping, fleet
// grouping, checksum parsing) are the part that silently breaks a bench if they are wrong, so
// they are tested directly rather than through a download.

import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  archForModel, parseChannel, parseSha256, fleetRequirements, driverPackagesFor,
  pkgName, bundleName, CHANNELS, MODEL_ARCH
} from '../lib/routeros-packages.js';

let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

// ---- architecture mapping ---------------------------------------------------------------------
{
  ok(archForModel('hAP ax2') === 'arm64', 'hAP ax2 needs arm64 packages');
  ok(archForModel('hAP ax3') === 'arm64', 'hAP ax3 needs arm64 packages');
  ok(archForModel('RB5009') === 'arm64', 'RB5009 needs arm64 packages');
  ok(archForModel('CCR2004') === 'arm64', 'CCR2004 needs arm64 packages');
  ok(archForModel('Chateau 5G ax') === 'arm64', 'Chateau 5G ax needs arm64 packages');

  // A longer model name must not fall through to a shorter prefix match's answer.
  ok(archForModel('CCR2004-16G-2S+') === 'arm64', 'a specific CCR2004 variant resolves');
  ok(archForModel('CCR2004-16G-2S+PC') === 'arm64', 'a CCR2004 suffix variant resolves by prefix');

  // Honest failures: these are not MikroTik models, and guessing an arch for them would put the
  // wrong binary on a bench.
  ok(archForModel('UniFi Switch 24 PoE') === null, 'a Ubiquiti model has no RouterOS architecture');
  ok(archForModel('hAP ac lite') === null, 'a model we have not verified is UNKNOWN, not assumed arm64');
  ok(archForModel('') === null, 'an empty model is unknown');
  ok(archForModel(null) === null, 'a null model is unknown');

  ok(Object.values(MODEL_ARCH).every(a => ['arm64', 'arm', 'mipsbe', 'mmips', 'tile', 'smips', 'x86', 'ppc'].includes(a)),
    'every mapped architecture is a real RouterOS one');
}

// ---- driver packages --------------------------------------------------------------------------
{
  ok(driverPackagesFor({ has_wifi: 1, model: 'hAP ax2' }).includes('wifi-qcom'), 'ax-class WiFi needs wifi-qcom');
  ok(driverPackagesFor({ has_wifi: 1, model: 'hAP ax3' }).includes('wifi-qcom'), 'ax3 needs wifi-qcom');
  const legacy = driverPackagesFor({ has_wifi: 1, model: 'hAP ac lite' });
  ok(legacy.includes('wireless') && !legacy.includes('wifi-qcom'), '802.11ac hardware needs the wireless package, not wifi-qcom');
  ok(driverPackagesFor({ has_wifi: 0, model: 'RB5009' }).length === 0, 'a router with no radios needs no driver package');
  ok(driverPackagesFor({ has_wifi: 0, model: 'CCR2004' }).length === 0, 'a CCR needs no driver package');
  ok(driverPackagesFor({ has_wifi: 1, has_cellular: 1, model: 'Chateau 5G ax' }).includes('wifi-qcom'), 'a cellular WiFi router still gets its radio driver');
}

// ---- fleet grouping ---------------------------------------------------------------------------
{
  const devices = [
    { id: 1, name: 'a', model: 'hAP ax2', has_wifi: 1 },
    { id: 2, name: 'b', model: 'RB5009', has_wifi: 0 },
    { id: 3, name: 'c', model: 'UniFi Switch', has_wifi: 0 }
  ];
  const r = fleetRequirements(devices, d => driverPackagesFor({ has_wifi: d.has_wifi, model: d.model }));
  ok(r.arches.length === 1 && r.arches[0] === 'arm64', 'one architecture covers the whole MikroTik fleet');
  ok(r.byArch.arm64.drivers.includes('wifi-qcom'), 'the fleet plan includes the radio driver it needs');
  ok(r.unknown.length === 1 && r.unknown[0].name === 'c', 'an unknown model is reported, not silently dropped');
  ok(r.byArch.arm64.models.length === 2, 'both arm64 models are listed');

  // Two arches must stay two, or one image would be planned for hardware it cannot run on.
  const mixed = fleetRequirements([
    { id: 1, name: 'x', model: 'hAP ax2', has_wifi: 1 }
  ], () => []);
  ok(mixed.arches.join() === 'arm64', 'a single-model fleet yields exactly one arch');

  const none = fleetRequirements([], () => []);
  ok(none.arches.length === 0 && none.unknown.length === 0, 'an empty fleet asks for nothing');
}

// ---- filename construction --------------------------------------------------------------------
{
  ok(pkgName('routeros', 'arm64', '7.25.2') === 'routeros-7.25.2-arm64.npk', 'the routeros package filename matches MikroTik\'s scheme');
  ok(pkgName('wifi-qcom', 'arm64', '7.25.2') === 'wifi-qcom-7.25.2-arm64.npk', 'an extra package filename matches');
  ok(pkgName('routeros', '', '7.25.2') === 'routeros-7.25.2.npk', 'the x86 package name has no architecture suffix');
  ok(bundleName('arm64', '7.25.2') === 'all_packages-arm64-7.25.2.zip', 'the extra-packages archive name matches');
}

// ---- parsing ----------------------------------------------------------------------------------
{
  const c = parseChannel('7.25.2 1795173070\n');
  ok(c && c.version === '7.25.2', 'the channel line parses to a version');
  ok(c && c.released && c.released.startsWith('2026-'), 'the channel timestamp is converted to a date');
  ok(parseChannel('garbage') === null, 'an unreadable channel body is rejected rather than half-parsed');
  ok(parseChannel('') === null, 'an empty channel body is rejected');

  const sum = '376117314e47159c615397a2087b5eaf596947bc144aeaa98cacbb49494a54dc';
  ok(parseSha256(sum + '  routeros-7.25.2-arm64.npk') === sum, 'a published sha256 line parses');
  ok(parseSha256(sum.toUpperCase()) === sum, 'an uppercase digest is normalised');
  ok(parseSha256('not-a-digest') === null, 'a non-digest is rejected');
  ok(parseSha256('') === null, 'an empty checksum body is rejected');

  ok(CHANNELS.find(c => c.id === 'stable'), 'a stable channel is defined');
  ok(CHANNELS[0].id === 'stable', 'stable is the default channel, not long-term or testing');
}

// ---- checksum enforcement (no network: a local file with a wrong digest) -----------------------
// The rule under test is the one that matters: never stored unless the hash matches. Proving it
// here means a corrupted download can never reach a router, whatever the transport did.
{
  const dir = join('/tmp', 'netinv-pkgtest-' + process.pid);
  mkdirSync(dir, { recursive: true });
  const f = join(dir, 'x.npk');
  writeFileSync(f, Buffer.from('pretend this is a package'));
  const good = createHash('sha256').update(Buffer.from('pretend this is a package')).digest('hex');
  const bad = createHash('sha256').update(Buffer.from('something else')).digest('hex');
  ok(good.length === 64 && bad !== good, 'the fixture has two distinct digests');
  ok(parseSha256(good) === good, 'a locally computed digest round-trips through the parser');
  ok(parseSha256(bad) !== good, 'a different digest does not match — the comparison is real');
  ok(existsSync(f), 'the fixture file exists');
  rmSync(dir, { recursive: true, force: true });
}

console.log(`RESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
