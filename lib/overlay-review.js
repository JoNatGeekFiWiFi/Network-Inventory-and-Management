// Compare stable identities, never a potentially reassigned address.
export function unmatched(devices, peers, members) {
  const keys = new Set(devices.map(d => d.wg_public_key));
  const nodes = new Set(devices.map(d => String(d.zt_node_id || '').toLowerCase()));
  const rows = [];
  for (const p of peers) {
    if (p?.public_key && !keys.has(p.public_key))
      rows.push({ overlay: 'WireGuard', identity: p.public_key, address: (p.allowed_ips || []).find(a => a.endsWith('/32')) || '' });
  }
  for (const m of members) {
    const id = String(m?.nodeId || m?.config?.nodeId || m?.id || '').toLowerCase();
    if (id && !nodes.has(id))
      rows.push({ overlay: 'ZeroTier', identity: id, address: (m.ipAssignments || m.config?.ipAssignments || [])[0] || '' });
  }
  return rows;
}

import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

// Keep observed addresses separate from active management targets and hub desired state.
export function inventoryReview(db, peers, members, onAdd) {
  const own = Object.values(networkInterfaces()).flat().map(i => i.address);
  const staff = db.prepare('SELECT public_key AS wg_public_key,address FROM wg_peers').all();
  const devices = db.prepare('SELECT wg_public_key,zt_node_id,mgmt_address,prev_mgmt_address,discovery_ref,discovery_address FROM devices').all();
  const taken = new Set([...own, ...staff.map(s => s.address), ...devices.flatMap(d =>
    [d.mgmt_address,d.prev_mgmt_address,d.discovery_address])].filter(Boolean).map(a => a.split('/')[0]));
  const seen = new Set(devices.map(d => d.discovery_ref));
  const candidates = unmatched([...devices,...staff],
    peers.filter(p => Array.isArray(p?.allowed_ips) && p.allowed_ips.length === 1 && typeof p.allowed_ips[0] === 'string'),
    members.filter(m => m?.config?.authorized === true));
  const rows = [];
  let added = 0;
  for (const r of candidates) {
    const ref = r.overlay + ':' + r.identity;
    if (seen.has(ref)) continue;
    seen.add(ref);
    const ip = String(r.address).replace(/\/32$/, '');
    const valid = r.overlay === 'ZeroTier' ? /^[a-f0-9]{10}$/.test(r.identity)
      : /^[A-Za-z0-9+/]{43}=$/.test(r.identity);
    if (!valid || !isIPv4(ip) || taken.has(ip)) continue;
    taken.add(ip);
    if (!onAdd) { rows.push(r); continue; }
    const result = db.prepare(`INSERT INTO devices
      (name,status,online,platform,mgmt_overlay,discovery_ref,discovery_address)
      VALUES (?, 'In stock',0,'unknown',?,?,?)`).run(r.overlay + ' · ' + ip,r.overlay,ref,ip);
    onAdd(result.lastInsertRowid);
    added++;
  }
  const pending = db.prepare(`SELECT id,name,discovery_address FROM devices WHERE discovery_ref IS NOT NULL
    AND archived_at IS NULL AND assigned_site_id IS NULL AND assigned_pop_id IS NULL
    AND status='In stock' ORDER BY id DESC`).all();
  return { rows, pending, added };
}
