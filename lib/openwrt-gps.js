// Read-only GPS fix polling plus per-reboot setting compliance for cellular OpenWrt routers.
// Coordinates are returned on demand only — never written to logs or inventory.

export function luaSerialAt(cmd) {
  const safe = String(cmd).replace(/[^A-Za-z0-9+?=,"_.-]/g, '');
  return [
    'for _,p in ipairs({"/dev/ttyUSB2","/dev/ttyUSB3","/dev/mhi_DUN"}) do',
    '  local f = io.open(p, "r+")',
    '  if f then',
    '    f:write("' + safe + '" .. string.char(13))',
    '    f:flush()',
    '    local out = {}',
    '    for _=1,12 do',
    '      local l = f:read("*l")',
    '      if l then out[#out+1] = l end',
    '      if l and (l:find("OK") or l:find("ERROR")) then break end',
    '    end',
    '    f:close()',
    // \\n, not \n: this is Lua source, and a raw newline inside a Lua string literal is a
    // syntax error — which on the router surfaces only as 'unfinished string' from lua -e.
    '    if #out > 0 then print(table.concat(out, "\\n")); os.exit(0) end',
    '  end',
    'end',
    'os.exit(1)',
  ].join('\n');
}

export async function modemAt(run, busId, cmd) {
  const r = await run(['gl_modem', '-B', busId, 'AT', cmd]);
  if (r && r.ok && /(?:^|\s)OK(?:\s|$)|\+QGPS|\+CME ERROR/.test(r.data || '')) return r;
  return run(['lua', '-e', luaSerialAt(cmd)]);
}

export async function findModemBus(run) {
  const buses = await run(['get_modem_bus.lua']);
  const ids = (buses.data || '').trim().split(/[,\s]+/).filter(x => /^[\da-f]{4}:[\da-f]{2}:[\da-f]{2}\.\d$/i.test(x));
  if (!buses.ok || ids.length !== 1) return null;
  return ids[0];
}

export async function pollGps(run) {
  const busId = await findModemBus(run);
  if (!busId) throw Error('No supported single PCI modem found');
  const at = c => modemAt(run, busId, c);
  const status = await at('AT+QGPS?');
  if (!status.ok || !/\+QGPS:\s*[01]\b/.test(status.data)) throw Error('GPS status unavailable');
  if (/\+QGPS:\s*0\b/.test(status.data)) throw Error('GPS is off on this modem');
  const loc = await at('AT+QGPSLOC=2');
  if (/\+CME ERROR:\s*516\b/.test(loc.data)) throw Error('No satellite fix yet. Try again shortly.');
  const f = (loc.data?.match(/\+QGPSLOC:\s*([^\r\n]+)/)?.[1] || '').split(',');
  const numeric = x => /^-?\d+(?:\.\d+)?$/.test(x);
  if (!loc.ok || f.length !== 11 || ![f[1],f[2],f[4],f[10]].every(numeric) ||
      Math.abs(+f[1])>90 || Math.abs(+f[2])>180 || !['2','3'].includes(f[5]) ||
      !/^\d{6}(?:\.\d+)?$/.test(f[0]) || !/^\d{6}$/.test(f[9])) throw Error('No valid GPS fix returned');
  const date = f[9], time = f[0];
  const utc = '20'+date.slice(4)+'-'+date.slice(2,4)+'-'+date.slice(0,2)+'T'+time.slice(0,2)+':'+time.slice(2,4)+':'+time.slice(4,6)+'Z';
  if (!Number.isFinite(Date.parse(utc))) throw Error('Invalid GPS timestamp');
  return {latitude:+f[1],longitude:+f[2],altitude:+f[4],satellites:+f[10],fix:+f[5],utc};
}

/**
 * Per-reboot setting compliance for OpenWrt routers.
 *
 * Uses a volatile stamp file in /tmp/run (tmpfs, cleared on every reboot) keyed by the active
 * compliance rules, so each enabled setting is checked and enforced once per router boot without
 * hammering the modem on every poll.
 */
export const COMPLIANCE_STAMP = '/tmp/run/netinv-compliance.stamp';

export async function ensureOpenWrtCompliance(run, settings = {}) {
  const rules = [];
  if (settings.gnss_enable_on_boot !== false) rules.push('gnss=1');
  if (!rules.length) return { ok: true, skipped: true, reason: 'no rules enabled', checks: [] };

  const stampWanted = rules.join(',');
  const cur = await run(['cat', COMPLIANCE_STAMP]).catch(() => ({ ok: false, data: '' }));
  if (cur && cur.ok && String(cur.data || '').trim() === stampWanted) {
    return { ok: true, cached: true, stamp: stampWanted, checks: rules };
  }

  const checks = [];
  if (settings.gnss_enable_on_boot !== false) {
    const busId = await findModemBus(run);
    if (!busId) {
      checks.push({ key: 'gnss', ok: true, applicable: false, detail: 'no PCI cellular modem' });
    } else {
      const st = await modemAt(run, busId, 'AT+QGPS?');
      if (!st.ok || !/\+QGPS:\s*[01]\b/.test(st.data || '')) {
        return { ok: false, error: 'Could not read GNSS status from modem', checks };
      }
      if (/\+QGPS:\s*1\b/.test(st.data)) {
        checks.push({ key: 'gnss', ok: true, applicable: true, changed: false, detail: 'GNSS already enabled' });
      } else {
        const en = await modemAt(run, busId, 'AT+QGPS=1');
        const verify = await modemAt(run, busId, 'AT+QGPS?');
        if (!en.ok || !verify.ok || !/\+QGPS:\s*1\b/.test(verify.data || '')) {
          return { ok: false, error: 'Failed to enable GNSS on modem', checks };
        }
        checks.push({ key: 'gnss', ok: true, applicable: true, changed: true, detail: 'GNSS enabled' });
      }
    }
  }

  await run(['sh', '-c', 'printf "%s\n" "$1" > "$2"', 'sh', stampWanted, COMPLIANCE_STAMP]);
  return { ok: true, cached: false, stamp: stampWanted, checks };
}
