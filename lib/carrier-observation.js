// Finance circuit numbers are service phones; hardware accountNumber is a billing account.
const phone = v => {
  const n = String(v ?? '').trim();
  if (!/^[+() .\d-]+$/.test(n)) return '';
  const d = n.replace(/\D/g, '');
  return /^1?\d{10}$/.test(d) ? d.slice(-10) : '';
};
export function projectLines(circuits, hardware) {
  return circuits.filter(r => /^(verizon|at&t|t-mobile)$/i.test(r.carrier) && r.status === 'in service' && r.login && phone(r.accountNumber))
    .map(r => ({carrier:r.carrier, account:r.login, phone:phone(r.accountNumber), sims:hardware.filter(h => h.accountNumber === r.login && phone(h.phone) === phone(r.accountNumber) && /^\d{18,22}$/.test(h.iccid)).map(h=>String(h.iccid))}));
}
export function matchLine(sim, lines) {
  const byPhone = lines.filter(l => l.phone === phone(sim.phone));
  const bySim = lines.filter(l => l.sims.includes(sim.iccid));
  if (byPhone.length !== 1 || bySim.some(l => l !== byPhone[0]) ||
      (byPhone[0].sims.length && !byPhone[0].sims.includes(sim.iccid))) return null;
  return byPhone[0];
}
