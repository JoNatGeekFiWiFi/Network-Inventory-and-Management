// OpenWrt writes: blocklist, DHCP, reboot, firmware, packages, WireGuard, batch firewall rules.
//
// Driven through the real driver against a pretend router that implements UCI the way rpcd does
// (staged changes, apply with rollback, confirm), so the exact sequence of calls is exercised.
import { createDriver, parseWirelessStatus } from '../lib/drivers/openwrt.js';
import { blocklistPlan, dhcpPlan, annotateLeases, wireguardPlan, firewallRuleFromBatch, PROTECTED_PACKAGES, BL_SET, BL_RULE } from '../lib/drivers/openwrt-write.js';
import { capsFor } from '../lib/drivers/index.js';
import { activeBlocklist } from '../lib/drivers/openwrt-write.js';
import { fw3Rules } from './fixtures/fw3-rules.mjs';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
// What the fw3 include would load: the list file named in the loader script the include points at.
const loaded = (staged, files) => {
  const inc = staged.firewall.netinv_blocklist_load, bs = staged.firewall.netinv_blocklist || {};
  if (inc) { const m = /f='([^']+)'/.exec(String(files[inc.path] || '')); return m ? String(files[m[1]] || '').split('\n').filter(Boolean) : []; }
  return bs.entry || [];
};


let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

function fakeRouter(initial = {}) {
  const committed = JSON.parse(JSON.stringify({ firewall: {}, dhcp: {}, network: {}, ...initial }));
  let staged = JSON.parse(JSON.stringify(committed));
  let changes = [];
  const log = [];
  const files = {};
  let validate = { valid: true, forceable: true, tests: { fwtool_signature: true, fwtool_device_match: true } };
  const call = async (object, method, params = {}) => {
    log.push(object + '.' + method); if (object !== 'file' && JSON.stringify(params || {}).length > 4000) log.push('BIGARG '.padEnd(4001, 'x'));
    const k = object + '.' + method;
    if (k === 'uci.get') return { ok: true, data: { values: staged[params.config] || {} } };
    if (k === 'uci.changes') return { ok: true, data: { changes: changes.length ? { x: changes.map(c => [c, 'x']) } : {} } };
    if (k === 'uci.add') { staged[params.config][params.name] = { '.type': params.type, ...params.values }; changes.push('add ' + params.name); return { ok: true, data: {} }; }
    if (k === 'uci.set') { Object.assign(staged[params.config][params.section], params.values); changes.push('set ' + params.section); return { ok: true, data: {} }; }
    if (k === 'uci.delete') { delete staged[params.config][params.section]; changes.push('del ' + params.section); return { ok: true, data: {} }; }
    if (k === 'uci.order') { const v = staged[params.config]; params.sections.forEach((n, i) => { if (v[n]) v[n]['.index'] = i; }); changes.push('order'); return { ok: true, data: {} }; }
    if (k === 'uci.revert') { staged = JSON.parse(JSON.stringify(committed)); changes = []; return { ok: true, data: {} }; }
    if (k === 'file.write') { files[params.path] = params.data; return { ok: true, data: {} }; }
    if (k === 'file.exec') {
      const out = (stdout) => ({ ok: true, data: { code: 0, stdout } });
      if (params.command === 'mkdir') return out('');
      if (params.command === 'sha256sum') return out(createHash('sha256').update(files[params.params[0]] || '').digest('hex') + '  ' + params.params[0]);
      if (params.command === '/etc/init.d/firewall') return out('');
      if (params.command === 'iptables') return out(fw3Rules({ drops: !!staged.firewall.netinv_blocklist_drop }));
      const bs = staged.firewall.netinv_blocklist || {};
      const e = loaded(staged, files);
      return out(params.params[0] === 'save' ? ['create netinv_blocklist hash:net family inet', ...e.map(ip => 'add netinv_blocklist ' + ip)].join('\n') : (bs.name ? 'netinv_blocklist' : ''));
    }
    if (k === 'uci.apply') return { ok: true, data: {} };
    if (k === 'uci.confirm') { Object.assign(committed, JSON.parse(JSON.stringify(staged))); changes = []; return { ok: true, data: {} }; }
    if (k === 'system.board') return { ok: true, data: { model: 'Test', release: { version: '23.05.3', distribution: 'OpenWrt' } } };
    if (k === 'system.reboot') return { ok: false, unreachable: true, error: 'connection closed' };
    if (k === 'system.validate_firmware_image') return { ok: true, data: validate };
    if (k === 'rpc-sys.upgrade_start') return { ok: true, data: {} };
    if (k === 'service.list' && !params.verbose) return { ok: true, data: { firewall: {} } };
    if (k === 'service.list') return { ok: true, data: { firewall: { triggers: [['config.change', ['if', ['eq', 'package', 'firewall'], ['run_script', '/etc/init.d/firewall', 'reload']], 1000]] } } };
    if (k === 'network.get_proto_handlers') return { ok: true, data: { static: {}, dhcp: {}, wireguard: {} } };
    return { ok: false, error: 'no such method ' + k };
  };
  const run = async (argv, opts = {}) => {
    log.push('run ' + argv.join(' '));
    if (argv[0] === 'dd') { files['/tmp/firmware.bin'] = opts.stdin; return { ok: true, data: '' }; }
    if (argv[0] === 'wc') return { ok: true, data: `${(files[argv[2]] || []).length} ${argv[2]}` };
    if (argv[0] === 'rm') { delete files[argv[2]]; return { ok: true, data: '' }; }
    if (argv[0] === 'opkg') return argv[1] === 'install' && argv[2] === 'nonexistent-pkg' ? { ok: false, error: 'Unknown package' } : { ok: true, data: 'Installing ' + (argv[2] || '') };
    if (argv[0] === 'iptables' && argv[1] === '-S') {
      const on = staged.firewall.netinv_blocklist_drop;
      return { ok: true, data: fw3Rules({ drops: !!on }) };
    }
    if (argv[0] === 'sh' && /cat > "\$2.tmp"/.test(argv[2])) { files[argv[5]] = opts.stdin; return { ok: true, data: '' }; }
    if (argv[0] === 'sh') return { ok: true, data: '' };
    if (argv[0] === 'sha256sum') return { ok: true, data: createHash('sha256').update(files[argv[1]] || '').digest('hex') + '  ' + argv[1] };
    if (argv[0] === 'ipset' && argv[1] === 'save') {
      const e = loaded(staged, files);
      return { ok: true, data: ['create netinv_blocklist hash:net family inet hashsize 1024 maxelem 65536 bucketsize 12 initval 0x5ea1c0de', ...e.map(ip => 'add netinv_blocklist ' + ip)].join('\n') };
    }
    return { ok: true, data: '' };
  };
  return { transport: { kind: 'test', call, run, async openWriteSession() { return { ok: true, transport: { call } }; } }, committed: () => committed, log, files, setValidate: (v) => { validate = v; }, dirty: () => { changes.push('someone else'); } };
}
const drv = (r, dev = {}) => createDriver({ mgmt_address: '10.1.1.1', admin_password: 'x', ...dev }, { transport: r.transport });

// ---- the Wi-Fi section fix ----
{
  const f = JSON.parse(readFileSync(new URL('./fixtures/katalyst-k500a.json', import.meta.url)));
  ok(parseWirelessStatus(f.wireless_status).map(x => x.section).join() === 'wifi2g,wifi5g', 'Wi-Fi networks now carry their UCI section — the edit form has something to send');
}

// ---- capabilities ----
{
  const c = capsFor('openwrt');
  ok(['dhcpWrite', 'blocklistPush', 'firmware', 'reboot', 'wireguardPush', 'packages'].every(x => c.includes(x)), 'OpenWrt now claims DHCP edit, blocklist, firmware, reboot, WireGuard and packages');
}

// ---- blocklist ----
{
  ok(blocklistPlan({}, []).length === 0, 'nothing to block, nothing there → no change');
  const add = blocklistPlan({}, ['203.0.113.5', '198.51.100.0/24', 'junk']);
  ok(add.length >= 2 && add[0].values.entry.join() === '198.51.100.0/24,203.0.113.5' && add[1].values.target === 'DROP', 'first push: an ipset of the addresses (junk dropped) and one DROP rule');
  const fw = { [BL_SET]: { '.type': 'ipset', entry: ['198.51.100.0/24', '203.0.113.5'] }, [BL_RULE]: { '.type': 'rule', src: 'wan' } };
  ok(blocklistPlan(fw, ['203.0.113.5', '198.51.100.0/24']).length === 0, 'same list → nothing staged, nothing applied');
  ok(blocklistPlan(fw, ['203.0.113.9']).map(o => o.op).join() === 'delete,add', 'changed list → the set is replaced, the rule kept');
  ok(blocklistPlan(fw, []).every(o => o.op === 'delete') && blocklistPlan(fw, []).length === 2, 'emptied list → both removed');

  ok(add[1].values.src === 'wan', 'the drop is a WAN-zone rule (lands in zone_wan_input, not appended to INPUT)');

  // One section, one owner. The stage-2 generator used to write its own `netinv_bl_drop` with
  // src='*', which fw3 put in the generic INPUT chain after the RELATED,ESTABLISHED accept. Both
  // rules were emitted, the driver's verifier looked for its own and rejected a change that had
  // applied, and every blocklist push rolled back. Measured on the lab unit.
  {
    const conflicted = {
      [BL_SET]: { '.type': 'ipset', '.index': 5, name: BL_SET, storage: 'hash' },
      netinv_bl_drop: { '.type': 'rule', '.index': 0, name: 'netinv: threat blocklist', src: '*', ipset: BL_SET, target: 'DROP' }
    };
    const p = blocklistPlan(conflicted, ['203.0.113.5'], { loader: '/etc/netinv/load-x.sh' });
    ok(p.some(o => o.op === 'delete' && o.section === 'netinv_bl_drop'), 'a competing src=* drop rule for the same set is removed');
    ok(p.filter(o => o.name === BL_RULE || o.section === BL_RULE).length === 1, 'exactly one blocklist drop rule survives');
    const keep = {
      [BL_SET]: { '.type': 'ipset', name: BL_SET, storage: 'hash' },
      [BL_RULE]: { '.type': 'rule', '.index': 0, name: 'netinv: threat blocklist', src: 'wan', ipset: BL_SET, target: 'DROP' },
      other_drop: { '.type': 'rule', '.index': 2, src: 'lan', ipset: 'other_set', target: 'DROP' }
    };
    const p2 = blocklistPlan(keep, ['203.0.113.5'], { loader: '/etc/netinv/load-x.sh' });
    ok(!p2.some(o => o.section === BL_RULE && o.op === 'delete') && !p2.some(o => o.section === 'other_drop'), 'an already-correct rule, and a drop for a different set, are left alone');
    // The order list must not name a section this same plan deletes: uci order rejects an unknown
    // section with exit 4, which failed the whole stage after every other op had succeeded.
    const ord1 = p.find(o => o.op === 'order');
    ok(!ord1 || !ord1.sections.includes('netinv_bl_drop'), 'the ordering step does not reference the section it is deleting');
    ok(!ord1 || ord1.sections.includes(BL_RULE), 'and does include the rule being created');
  }
  const withAllow = { cfg01: { '.type': 'defaults', '.index': 0 }, cfg02: { '.type': 'zone', '.index': 1 }, cfg03: { '.type': 'rule', name: 'Allow-SSH', '.index': 2 } };
  const ord = blocklistPlan(withAllow, ['203.0.113.5']).find(o => o.op === 'order');
  ok(ord && ord.sections.join() === 'cfg01,cfg02,netinv_blocklist_drop,cfg03', 'new drop is ordered ahead of the existing Allow-* rules');
  const oldRule = { ...withAllow, [BL_SET]: { '.type': 'ipset', entry: ['203.0.113.5'], '.index': 3 }, [BL_RULE]: { '.type': 'rule', src: '*', '.index': 4 } };
  const mig = blocklistPlan(oldRule, ['203.0.113.5']);
  ok(mig.some(o => o.op === 'set' && o.values.src === 'wan') && mig.some(o => o.op === 'order'), 'an old src=* rule is moved to the WAN zone and to the front');
  const set1 = 'create netinv_blocklist hash:net family inet hashsize 1024\nadd netinv_blocklist 192.0.2.217';
  ok(activeBlocklist(fw3Rules(), set1, ['192.0.2.217']), 'Spark-shaped layout with WAN-zone drops first is accepted');
  ok(!activeBlocklist(fw3Rules({ drops: false }), set1, ['192.0.2.217']), 'set populated but no drop → refused');
  ok(!activeBlocklist(fw3Rules({ extraWan: ['-A zone_wan_input -p tcp -m tcp --dport 22 -j ACCEPT'] }), set1, ['192.0.2.217']), 'a WAN Allow ahead of the drops → refused');
  ok(!activeBlocklist(fw3Rules({ shadow: '-A INPUT -p tcp -m tcp --dport 22 -j ACCEPT' }), set1, ['192.0.2.217']), 'an unbound INPUT accept ahead of WAN dispatch → refused');
  ok(!activeBlocklist(fw3Rules({ shadow: '-A INPUT -i eth0 -j ACCEPT' }), set1, ['192.0.2.217']), 'an accept on a WAN device ahead of dispatch → refused');
  ok(!activeBlocklist(fw3Rules().replace('-N input_wan_rule', '-N input_wan_rule\n-A input_wan_rule -j ACCEPT'), set1, ['192.0.2.217']), 'a non-empty custom WAN chain → refused');
  ok(!activeBlocklist(fw3Rules(), set1, ['192.0.2.218']), 'wrong set membership → refused');
  const r = fakeRouter();
  const out = await drv(r).pushBlocklist(['203.0.113.5']);
  ok(out.ok && r.committed().firewall[BL_SET] && r.committed().firewall[BL_RULE], 'pushed through UCI and confirmed');
  ok(r.log.includes('uci.apply') && r.log.includes('uci.confirm') && r.log.indexOf('uci.apply') < r.log.indexOf('uci.confirm'), 'with apply-then-confirm (the router rolls back if we lose it)');
  const set0 = r.committed().firewall[BL_SET];
  const inc0 = r.committed().firewall.netinv_blocklist_load;
  ok(!set0.entry && !set0.loadfile && set0.storage === 'hash', 'the fw3 set carries no entries (no huge UCI list, no fw3 loadfile)');
  ok(inc0 && inc0.type === 'script' && String(inc0.reload) === '1' && /^\/etc\/netinv\/load-[0-9a-f]{16}\.sh$/.test(inc0.path), 'a reload-time include points at a content-addressed loader');
  const lf = /f='([^']+)'/.exec(String(r.files[inc0.path]))[1];
  ok(String(r.files[lf]) === '203.0.113.5\n' && /ipset restore/.test(String(r.files[inc0.path])) && /ipset swap/.test(String(r.files[inc0.path])), 'the loader swaps in exactly the list from its file');
  const r2 = fakeRouter(); await drv(r2).pushBlocklist(['203.0.113.5']);
  const out2 = await drv(r2).pushBlocklist(['203.0.113.5', '203.0.113.6']);
  const inc2 = r2.committed().firewall.netinv_blocklist_load;
  ok(out2.ok && inc2.path !== inc0.path && r2.log.filter(l => l === 'uci.set').length >= 1, 'a changed list repoints the include instead of rebuilding the set');
  const big = Array.from({ length: 6300 }, (_, i) => `10.${Math.floor(i / 250)}.${i % 250}.1`).map(x => x.replace(/^10\./, '198.'));
  const rb = fakeRouter();
  const outBig = await drv(rb).pushBlocklist(big);
  ok(outBig.ok && !rb.log.some(l => l.length > 4000), 'a 6300-address list never goes on a command line or into a ubus argument');
  const again = await drv(r).pushBlocklist(['203.0.113.5']);
  ok(again.ok && again.unchanged, 'pushing the same list again changes nothing');
  const d2 = fakeRouter(); d2.dirty();
  ok(!(await drv(d2).pushBlocklist(['203.0.113.5'])).ok, 'a router with someone else\'s unsaved edits is refused');
}

// ---- DHCP ----
{
  const mac = 'aa:bb:cc:dd:ee:01';
  ok(dhcpPlan({}, { mac, ip: '192.168.1.50', host: 'Front Desk', action: 'make-static' }).ops[0].values.name === 'Front-Desk', 'make-static adds a reservation, hostname cleaned');
  const luci = { cfg01: { '.type': 'host', mac: 'AA:BB:CC:DD:EE:01', ip: '192.168.1.20', name: 'printer' } };
  ok(dhcpPlan(luci, { mac, ip: '192.168.1.50', action: 'make-static' }).ops[0].op === 'set', 'an existing LuCI reservation is updated, not duplicated');
  const blk = dhcpPlan(luci, { mac, action: 'block' }).ops[0];
  ok(blk.values.ip === 'ignore' && blk.values.netinv_ip === '192.168.1.20', 'block tells dnsmasq to ignore the MAC and remembers the address');
  const blocked = { cfg01: { ...luci.cfg01, ip: 'ignore', netinv_ip: '192.168.1.20' } };
  ok(dhcpPlan(blocked, { mac, action: 'unblock' }).ops[0].values.ip === '192.168.1.20', 'unblock puts the reservation back');
  const ours = { netinv_h_aabbccddee01: { '.type': 'host', mac: 'AA:BB:CC:DD:EE:01', ip: 'ignore', netinv_block: '1' } };
  ok(dhcpPlan(ours, { mac, action: 'unblock' }).ops[0].op === 'delete', 'a block we created from nothing is removed entirely');
  ok(/dynamic lease/.test(dhcpPlan({}, { mac, action: 'remove' }).error), 'removing a dynamic lease explains there is nothing to remove');
  ok(dhcpPlan({}, { mac: 'nope', action: 'block' }).error && dhcpPlan({}, { mac, ip: '999.1.1.1', action: 'make-static' }).error, 'bad MAC / IP refused');
  const leases = annotateLeases([{ id: 'x', mac: 'AA:BB:CC:DD:EE:01', address: '192.168.1.20', dynamic: true }], { ...blocked, cfg02: { '.type': 'host', mac: 'AA:BB:CC:DD:EE:02', ip: 'ignore', name: 'tv' } });
  ok(leases[0].blocked && !leases[0].dynamic && leases.length === 2 && leases[1].blocked && leases[1].host === 'tv', 'the lease list shows reservations and blocks, including blocked devices with no lease');

  const r = fakeRouter();
  ok((await drv(r).dhcpAction({ mac, ip: '192.168.1.50', host: 'pc', action: 'make-static' })).ok && Object.values(r.committed().dhcp).some(h => h.ip === '192.168.1.50'), 'make-static lands on the router');
}

// ---- reboot ----
{
  ok((await drv(fakeRouter()).reboot()).ok, 'reboot: the connection dropping as it goes down counts as success');
}

// ---- firmware ----
{
  const r = fakeRouter();
  ok(!(await drv(r).sysupgrade(Buffer.alloc(10))).ok, 'a tiny file is refused before anything is sent');
  const img = Buffer.alloc(2 * 1024 * 1024, 7);
  const good = await drv(r).sysupgrade(img, { keep: true });
  ok(good.ok && good.stage === 'flashing' && r.log.includes('rpc-sys.upgrade_start'), 'a valid image is uploaded, checked by the router, then flashed');
  ok(r.log.indexOf('system.validate_firmware_image') < r.log.indexOf('rpc-sys.upgrade_start'), 'the router checks the image BEFORE the flash starts');
  const bad = fakeRouter(); bad.setValidate({ valid: false, forceable: false, tests: { fwtool_device_match: false } });
  const refused = await drv(bad).sysupgrade(img);
  ok(!refused.ok && refused.stage === 'validate' && /fwtool_device_match/.test(refused.error) && !bad.log.includes('rpc-sys.upgrade_start'), 'an image for the wrong hardware is refused and never flashed');
  ok(bad.log.includes('run rm -f /tmp/firmware.bin'), 'and the rejected image is removed from the router\'s memory');
}

// ---- packages ----
{
  const r = fakeRouter();
  ok((await drv(r).packageAction('install', 'tcpdump')).ok, 'install a package');
  ok(!(await drv(r).packageAction('install', 'bad name; rm -rf /')).ok, 'package names are validated');
  const prot = await drv(r).packageAction('remove', 'dropbear');
  ok(!prot.ok && /core/.test(prot.error) && PROTECTED_PACKAGES.has('zerotier'), 'packages we manage the router through cannot be removed');
  ok((await drv(r).packageAction('remove', 'tcpdump')).ok && (await drv(r).packageAction('update')).ok, 'remove and update lists');
}

// ---- WireGuard ----
{
  const key = 'A'.repeat(43) + '=';
  const cfg = { privateKey: key, address: '10.147.21.40', prefix: 24, serverPub: 'B'.repeat(43) + '=', endpointHost: 'hub.example.com', endpointPort: '51820', allowed: '10.147.0.0/16' };
  const p = wireguardPlan({ network: {}, firewall: {} }, cfg);
  ok(p.ops.map(o => o.type).join() === 'interface,wireguard_wg_mgmt,zone', 'interface, hub peer and a management zone');
  ok(p.ops[1].values.route_allowed_ips === '0', 'allowed IPs do not add routes (cannot hijack the path we manage it through)');
  ok(p.ops[2].values.input === 'ACCEPT' && p.ops[2].values.forward === 'REJECT', 'the zone lets us in but routes nothing through');
  ok(wireguardPlan({ network: { wg_mgmt: {}, netinv_wg_hub: {} }, firewall: { z: { '.type': 'zone', network: ['wg_mgmt'] } } }, cfg).ops.every(o => o.op === 'set'), 'a second push updates in place');
  ok(wireguardPlan({}, { ...cfg, privateKey: 'short' }).error, 'a bad key is refused');
  const r = fakeRouter();
  ok((await drv(r).pushWireguard(cfg)).ok && r.committed().network.wg_mgmt.proto === 'wireguard', 'pushed to the router through UCI');
}

// ---- batch firewall rule ----
{
  const rr = firewallRuleFromBatch({ chain: 'input', action: 'drop', protocol: 'tcp', dst_port: '23', src_address: '203.0.113.0/24' });
  ok(rr.op.values.target === 'DROP' && rr.op.values.src === 'wan' && rr.op.values.dest_port === '23' && !rr.op.values.dest, 'input rule from the Batch page');
  ok(firewallRuleFromBatch({ chain: 'forward', action: 'accept' }).op.values.dest === 'lan', 'forward rule goes wan → lan');
  ok(firewallRuleFromBatch({ chain: 'output', action: 'drop' }).error && firewallRuleFromBatch({ chain: 'input', action: 'drop', dst_port: '1;reboot' }).error, 'unsupported chain or a bad port is refused');
}

console.log(`RESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
