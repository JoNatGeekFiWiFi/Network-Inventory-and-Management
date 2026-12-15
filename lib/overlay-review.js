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
