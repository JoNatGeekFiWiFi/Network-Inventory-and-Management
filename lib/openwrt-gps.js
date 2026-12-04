// Read only: no engine enable, no tracking job, no coordinates written to logs or inventory.
export async function pollGps(run) {
  const buses = await run(['get_modem_bus.lua']);
  const ids = (buses.data || '').trim().split(/[,\s]+/).filter(x => /^[\da-f]{4}:[\da-f]{2}:[\da-f]{2}\.\d$/i.test(x));
  if (!buses.ok || ids.length !== 1) throw Error('No supported single PCI modem found');
  const at = c => run(['gl_modem','-B',ids[0],'AT',c]);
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
