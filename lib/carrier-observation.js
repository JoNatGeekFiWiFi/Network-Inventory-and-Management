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

// An unavailable index is not negative evidence. Reuse a verification only for
// the same physical SIM and service number, retaining the original evidence date.
export function observedBilling(sim, lines, previous, seen) {
  if (!sim) return null;
  const line = lines == null ? null : matchLine(sim, lines);
  const cached = lines == null && previous?.account &&
    /^\d{18,22}$/.test(sim.iccid) && sim.iccid === previous.iccid &&
    phone(sim.phone) && phone(sim.phone) === phone(previous.phone);
  return {...sim, seen, account: line?.account ?? (cached ? previous.account : null),
    carrier: line?.carrier ?? (cached ? previous.carrier : null),
    verifiedAt: line ? seen : cached ? previous.verifiedAt ?? previous.seen : null,
    cached: Boolean(cached)};
}
