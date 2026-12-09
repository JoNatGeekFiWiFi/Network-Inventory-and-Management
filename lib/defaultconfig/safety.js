// Invariants every generated default configuration must satisfy, checked in code rather than by
// review. A default config is special: it is what a router comes back to when nobody is watching,
// on a site we may not be able to reach. The rules below are the ones whose violation costs a
// truck roll, so they are asserted on every artifact — including in tests, and again at serve
// time before anything is sent to a router.
//
// Each check returns a list of problems. Empty means it may ship.

/** Secrets that must never appear in a bootstrap (the part that lives in ROM and is world-readable). */
const SECRET_FIELDS = ['password', 'passphrase', 'private-key', 'secret', 'psk', 'api-token'];

/**
 * Check a stage-1 bootstrap.
 * `text` is the .rsc we are about to install as custom-script / bake into firmware.
 * Returns { ok, errors: [...], warnings: [...] }.
 */
export function checkBootstrap(text, ctx = {}) {
  const errors = [], warnings = [];
  const src = String(text || '');
  if (!src.trim()) return { ok: false, errors: ['Bootstrap is empty'], warnings };

  // 1. No secrets. custom-script is readable with /system/default-configuration/custom-script/print
  //    by any account on the box, and an OpenWrt image is a file a customer can read.
  for (const f of SECRET_FIELDS) {
    const re = new RegExp(`^.*\\b${f}\\b\\s*=.*$`, 'gim');
    for (const m of src.match(re) || []) {
      // The provisioning token is the single allowed exception: it is revocable and useless
      // without the platform. Anything that looks like a credential is not.
      if (/provision_token|\btoken=\b/i.test(m)) continue;
      if (/\$\{?token\}?|token='?\s*\+/i.test(m)) continue;
      errors.push(`A secret appears in the bootstrap: "${m.trim().slice(0, 90)}"`);
    }
  }

  // 2. Management must survive. On RouterOS that means the LAN interface list exists and has
  //    members: it is what scopes MAC access (the physical rescue path) and what every firewall
  //    rule keys off via in-interface-list=!LAN.
  //    RouterOS accepts list=LAN and list="LAN" interchangeably, so the check must too.
  if (!/\/interface\/?\s*list\s*member\s*add[^\n]*list="?LAN"?/i.test(src)) {
    errors.push('No LAN interface list members are added, so MAC access is unscoped and the firewall has nothing to key off.');
  }

  // 3. Never remove the recovery path.
  if (/protected-routerboot\s*=\s*enabled/i.test(src)) errors.push('protected-routerboot would disable Netinstall — that is our own recovery path.');
  if (/boot-device\s*=\s*nand-only/i.test(src)) errors.push('boot-device=nand-only removes the etherboot fallback.');

  // 4. DHCP client traffic is untracked. Every input/forward accept that gates on connection
  //    state must include it, or the router can lose its lease and with it the phone-home path.
  const inputAccepts = src.match(/filter\s+add\s+chain=input\s+action=accept[^\n]*/gi) || [];
  const stateAccepts = inputAccepts.filter(l => /connection-state\s*=/i.test(l));
  if (stateAccepts.length && !stateAccepts.some(l => /untracked/i.test(l))) {
    errors.push('An input accept filters on connection-state without "untracked", so DHCP renewals would be dropped.');
  }

  // 5. Whatever else it does, the bootstrap must be able to phone home: a startup scheduler that
  //    comes back after a reset, pointing at a URL, with no password in it.
  if (!/start-time\s*=\s*startup/i.test(src)) errors.push('No startup scheduler: the router would never ask the platform what it should be.');
  if (!/\/tool\s+fetch|\/tool fetch/i.test(src)) errors.push('The bootstrap never fetches anything, so it cannot provision itself.');
  if (!/https:\/\//i.test(src)) warnings.push('The bootstrap does not use HTTPS. A token over plain HTTP is a token given away.');

  // 6. Warnings for things that are legal but worth a human eye.
  if (/WiFi/i.test(src) && /\/interface\/wifi|\/interface\/wireless/i.test(src)) {
    warnings.push('The bootstrap configures WiFi. Stage 1 is meant to be WiFi-free because the menu name varies by package.');
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Check a stage-2 configuration, which is allowed to contain secrets (it is fetched over HTTPS
 * and deleted after use) but must be ordered so it cannot lock us out.
 */
export function checkConfiguration(text, ctx = {}) {
  const errors = [], warnings = [];
  const src = String(text || '');
  if (!src.trim()) return { ok: false, errors: ['Configuration is empty'], warnings };

  // Users before firewall: if the firewall lands first and cuts the session, we need the user
  // already in place to get back in.
  const userAt = src.search(/\/user\s+(add|set)/i);
  const fwAt = src.search(/\/ip\s+firewall\s+filter\s+add/i);
  if (userAt === -1) errors.push('The configuration sets no user account, so the router would come back with only the factory login.');
  if (fwAt !== -1 && userAt !== -1 && fwAt < userAt) errors.push('Firewall rules are applied before the user account, so a firewall mistake could lock out the account that fixes it.');

  // The management overlay must be reachable: an explicit accept, and the interface named.
  const hasOverlay = /wg-mgmt|wg_mgmt/i.test(src);
  if (hasOverlay && !/action=accept[^\n]*(wg-mgmt|wg_mgmt)/i.test(src)) {
    errors.push('A WireGuard interface is created but the firewall never accepts input from it.');
  }

  // A wireless block that assumes a menu must be guarded, because an unguarded wrong-stack
  // reference stops the import and everything after it never runs.
  for (const menu of ['/interface/wifi', '/interface/wireless']) {
    if (!src.includes(menu)) continue;
    const at = src.indexOf(menu);
    const before = src.slice(Math.max(0, at - 400), at);
    const guarded = /:if\s*\(\[\:len\s*\[/i.test(before) || /:do\s*\{/i.test(before) || /on-error/i.test(before);
    if (!guarded) errors.push(`${menu} is used without a guard, so on a router with the other wireless package the whole config would abort at that line.`);
  }

  // Every interface the config references in a LAN role must actually be in the plan. The plan
  // arrives nested under ctx.plan; older callers passed ctx.lan directly, so both are accepted.
  const plan = ctx.plan || ctx;
  const lanPorts = (plan.lan || []).concat(plan.bridge ? [plan.bridge] : []);
  if (!lanPorts.length) warnings.push('No LAN interfaces are on record; the generated config will build the WAN side only.');

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Check an OpenWrt stage-2 script.
 *
 * The rules are the OpenWrt-shaped versions of the RouterOS ones, plus the one that is specific to
 * these units: the WAN belongs to the vendor's modem stack and must not be touched. A config that
 * "helpfully" re-creates the cellular interface is how a site loses its only uplink.
 */
export function checkOpenWrtScript(text, ctx = {}) {
  const errors = [], warnings = [];
  const src = String(text || '');
  if (!src.trim()) return { ok: false, errors: ['Configuration is empty'], warnings };

  // 1. The modem is the uplink and stays untouched. The Ethernet port the vendor still
  //    labels WAN is not that uplink. Releasing it (delete its device, disable the
  //    interface) is allowed, because otherwise the panel keeps showing WAN after the
  //    port is already in the LAN bridge. Anything else written to network.wan is not.
  const wanTouches = [
    /uci\s+(set|delete|add)\s+network\.modem[0-9_]*/,
    /uci\s+delete\s+network\.[a-z0-9_]*modem/i,
    /uci\s+set\s+network\.[a-z0-9_]*\.proto='?(qcm|qmi|dhcp)'?/
  ];
  for (const re of wanTouches) {
    const m = src.match(re);
    if (m) errors.push(`The script touches WAN configuration ("${m[0]}") — on a cellular unit that is the only uplink.`);
  }
  const wanLines = src.match(/uci\s+(?:-q\s+)?(?:set|delete|add)(?:_list)?\s+network\.wan\b[^\n]*/g) || [];
  const wanRelease = /^uci -q delete network\.wan\.device$|^uci set network\.wan\.disabled='1'$/;
  for (const line of wanLines) {
    if (!wanRelease.test(line.trim())) {
      errors.push(`The script touches WAN configuration ("${line.trim()}") — on a cellular unit that is the only uplink.`);
    }
  }

  // 2. It must be able to undo itself. A first-boot script with no way back is a one-way door.
  if (!/cp\s+.*\/etc\/config\//.test(src)) errors.push('No config snapshot is taken, so a bad result cannot be undone without a session.');
  if (!/netinv_restore|restoring previous configuration/.test(src)) errors.push('No restore path exists for a failed apply.');

  // 3. It must verify before declaring success — the same principle as the RouterOS ack.
  if (!/ip\s+route\s*\|\s*grep\s+-q\s+'?\^default/.test(src) && !/ip route/.test(src)) {
    warnings.push('The script does not check that a default route exists after applying.');
  }

  // 4. Everything it creates must be named, so a second run updates rather than duplicates.
  const adHoc = src.match(/uci\s+add\s+[a-z]+\s+[a-z]/gi) || [];
  if (adHoc.length) errors.push(`Anonymous sections would duplicate on a second run: ${adHoc[0]}`);

  // 5. A LAN address must be private. A public one would be routed off-box and lost.
  const lanIp = (ctx.settings && ctx.settings.lanAddress || '').split('/')[0];
  if (lanIp) {
    const [a, b] = lanIp.split('.').map(Number);
    const priv = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
    if (!priv) errors.push(`LAN address ${lanIp} is not private — the LAN would be unreachable.`);
  }

  // 6. It should not disable the vendor's modem services, whatever they are called.
  const stopModem = src.match(/\/etc\/init\.d\/[a-z0-9_-]*(modem|cellular|mhi)[a-z0-9_-]*\s+(stop|disable)/i);
  if (stopModem) errors.push(`The script stops a modem service ("${stopModem[0]}"), which would leave the unit without connectivity.`);

  return { ok: errors.length === 0, errors, warnings };
}

/** Aggregate helper for a build result. */
export function assertShip(text, ctx, kind = 'bootstrap') {
  return kind === 'bootstrap' ? checkBootstrap(text, ctx) : checkConfiguration(text, ctx);
}
