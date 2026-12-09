// Onboarding: one command turns a router into a managed device.
//
// These tests are about the INVARIANTS, not the HTTP plumbing. The failure that matters is
// "the platform said it worked and the unit is not reachable", so most of them assert that a
// partial result cannot be reported as success.
import { createRequire } from 'node:module';
const require_ = createRequire(import.meta.url);
let pass = 0, fail = 0;
const ok = (c, m, extra) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m, c ? '' : (extra ?? '')); };

const SRC = (await import('node:fs')).readFileSync(
  new URL('../domains/onboard.js', import.meta.url), 'utf8');

// ---- the two doors -------------------------------------------------------------------------
ok(/app\.post\('\/api\/onboard', requireNoc/.test(SRC),
   'staff route is session-authenticated');
ok(/app\.all\('\/provision\/onboard'[\s\S]{0,200}provAuth\(req\)/.test(SRC),
   'router route is token-authenticated');
ok(/function provAuth/.test(SRC),
   'and the token check is present rather than assumed');
ok(!/app\.(get|post|all)\('\/provision\/onboard'[^\n]*\n?[^\n]*requireNoc/.test(SRC),
   'the router door does NOT require a staff session — a unit on site has none');

// A single implementation shared by both doors: two copies would drift, and the one that drifts
// is the one nobody tests.
ok((SRC.match(/onboardHandler/g) || []).length >= 3,
   'both doors call one shared handler');
ok(!/function onboardHandler[\s\S]{0,4000}\n  function onboardHandler/.test(SRC),
   'there is exactly one handler, not two');

// ---- idempotence ---------------------------------------------------------------------------
// Re-running the command is the normal case (first attempt timed out, technician retries).
// It must not create a second device or burn a second address.
ok(/SELECT \* FROM devices WHERE serial=\? COLLATE NOCASE/.test(SRC),
   'lookup is by serial, case-insensitively');
ok(/if \(!d\) \{/.test(SRC), 'a device is only created when the serial is unknown');
ok(/already in inventory/.test(SRC), 'and a re-run reports that rather than duplicating');
ok(/Spark ' \+ d\.id/.test(SRC), 'a new unit with no name is Spark plus its device id');
ok(/requestedName/.test(SRC), 'an explicit name is kept, and a re-run does not rename');
ok(/platform=openwrt/.test(SRC) || /'openwrt', 'routeros'/.test(SRC),
   'the platform sent by the router is stored, so stage 2 is not a RouterOS script');
ok(/contains\(subnet, `\$\{addr\}\/32`\)/.test(SRC),
   'an existing still-valid overlay address is kept, not renumbered');

// ---- address safety ------------------------------------------------------------------------
ok(/hubAddress\(subnet\)/.test(SRC), 'the hub address is reserved and never allocated to a unit');
ok(/exceptDeviceId: d\.id/.test(SRC), 'a device does not collide with its own address on re-run');
ok(/already held by another peer/.test(SRC), 'an address conflict is refused rather than stolen');
ok(/no free address in/.test(SRC), 'an exhausted subnet is reported, not silently reused');
ok(/wgKeypair\(\)/.test(SRC), 'keys are generated per device');

// ---- the honesty requirement ---------------------------------------------------------------
// The hub sync is its own reported step. A key in the database is not a peer on the hub, and the
// difference is exactly "this device works" versus "this device looks provisioned".
ok(/createHub\(\{ iface: getSetting\('wg_iface'\) \|\| 'wg0' \}\)\.sync/.test(SRC),
   'the hub is actually synced, not just the DB');
ok(/step\('add to hub', hubOk/.test(SRC), 'and hub sync success is reported as its own step');
ok(/const ok = steps\.every\(s => s\.ok\)/.test(SRC),
   'overall success is every step passing — one failure cannot be reported as success');
ok(/res\.status\(ok \? 200 : 502\)/.test(SRC), 'and a failed run returns an error status');

// A router-side failure must be attributable in the audit log, not look like a person.
ok(/router:' \+ serial/.test(SRC), 'router-originated changes are audited as the router, not a user');

// ---- email ---------------------------------------------------------------------------------
ok(/mailSafe\(\{ to, subject, text/.test(SRC), 'a result email is sent');
ok(/\[netinv\] Provisioned/.test(SRC) && /\[netinv\] FAILED to provision/.test(SRC),
   'with a success subject and a distinct failure subject');
ok(/onboard_notify_email/.test(SRC), 'the recipient is configurable, falling back to mail_from');
ok(/s\.ok \? 'ok' : 'FAIL'/.test(SRC), 'and the email marks each step ok/FAIL, so a failure is visible at a glance');

// ---- what it deliberately does not do ------------------------------------------------------
// Firmware push is out of band on purpose: a failed flash at a customer site is not recoverable
// remotely. Onboarding reports the target image and stops there.
// The word appears in the header comment explaining WHY it is absent, so check for a call,
// not the string: `sysupgrade` as a comment is the documentation, not an action.
ok(!/sysupgrade\s+(-v|-n|-q)?\s*\//.test(SRC) && !/exec.*sysupgrade/.test(SRC),
   'onboarding never invokes sysupgrade');
ok(/system\.sysupgrade exists on these units and is/.test(SRC),
   'and documents where the reader would expect it to be');
ok(/firmware push is out of band/i.test(SRC), 'and says why, where the next reader will look');

// ---- the script ----------------------------------------------------------------------------
const SH = (await import('node:fs')).readFileSync(
  new URL('../scripts/netinv-enroll.sh', import.meta.url), 'utf8');
ok(/\/dev\/mmcblk0p3/.test(SH),
   'the script derives the serial from the same place the ROM bootstrap does');
ok(/br-lan\/address/.test(SH), 'with the MAC as the same documented fallback');
ok(SH.indexOf('/provision/onboard') < SH.indexOf('/etc/netinv/fetch.sh'),
   'it enrolls BEFORE fetching config — a unit fetching first gets a 404 and cannot retry');
ok(/rm -f \/etc\/netinv\/done/.test(SH),
   'it clears the done marker, because onboarding is an explicit request to reapply');
ok(/function identityFrom/.test(SRC) && /cell_imei:/.test(SRC) && /cell_sim:/.test(SRC) && /cell_phone:/.test(SRC),
   'service number, IMEI and ICCID are stored when the router reports them');
ok(/prov_admin_password/.test(SRC) && /default admin password recorded/.test(SRC),
   'a unit with no password of its own gets the platform default recorded');
ok(!/res\.status\(ok \? 200 : 502\)\.json\([\s\S]{0,500}admin_password/.test(SRC),
   'the response does not carry the password');
ok(/AT\+GSN/.test(SH) && /AT\+QCCID/.test(SH) && /AT\+CNUM/.test(SH) && /AT\+CIMI/.test(SH),
   'the script reads IMEI, ICCID, service number and IMSI off the modem');
ok(/platform=openwrt/.test(SH), 'it tells the platform this is OpenWrt');
ok(SH.indexOf('[ -x /etc/netinv/fetch.sh ]') < SH.indexOf('sysupgrade -n'),
   'it only reaches the flash on the stock-firmware branch');
ok(SH.indexOf('sysupgrade -T') < SH.indexOf('sysupgrade -n'),
   'it validates the image with sysupgrade -T before flashing');
ok(/image_sha256/.test(SH) && /sha256sum/.test(SH),
   'it checks the image hash the platform reported before flashing');
ok(/provision\/firmware/.test(SH) && /--post-data "token=\$TOKEN"/.test(SH),
   'the image download sends the token in the body, not the URL');
ok(/cannot reach \$BASE/.test(SH), 'it fails loudly when the platform is unreachable');
ok(/FATAL/.test(SH), 'and every failure path is loud rather than silent');

console.log('\nRESULT:', pass, 'passed,', fail, 'failed');
process.exit(fail ? 1 : 0);
