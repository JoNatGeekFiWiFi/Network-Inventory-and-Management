// Run the REAL generated fetch.sh under busybox ash, against fake uci/ip/wget/sleep and a simulated
// clock, and assert what it DOES.
//
// Why this exists: the bootstrap's other tests match its text, and every failure that cost a site
// visit (respawn re-applying forever, giving up after one APN pass, a 46-minute dark unit) was a
// behaviour that text matching could not see. Those were all found on the one lab router. These
// scenarios find that class of bug in seconds, on any machine with busybox.
//
// The script is extracted from bootstrapScript() and only its absolute paths are rewritten into a
// sandbox directory. Nothing here touches the real /etc.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bootstrapScript } from '../lib/defaultconfig/bootstrap.js';

let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

let BUSYBOX = null;
try { BUSYBOX = execFileSync('sh', ['-c', 'command -v busybox']).toString().trim(); } catch {}
if (!BUSYBOX) {
  console.log('SKIP busybox is not installed; behaviour scenarios need it');
  console.log('\nRESULT: 0 passed, 0 failed');
  process.exit(0);
}

const full = bootstrapScript({ baseUrl: 'https://hub.test', token: 'TOK', apns: ['apn_a', 'apn_b', 'apn_c'], apnWait: 20, apnRounds: 2, apnFirstWait: 120 });
const fetchSrc = full.split("cat > /etc/netinv/fetch.sh <<'NETINV_FETCH'\n")[1].split('\nNETINV_FETCH\n')[0];

/**
 * Build a sandbox and run fetch.sh in it.
 * scenario: {
 *   apn: initial modem APN ('' = none), routeAt: { [apn]: secondsOfClock } (route appears once the
 *   clock passes that while that APN is set), fetch: ['fail'|'refuse'|'ok-applies'|'ok-rollback', ...]
 *   consumed one per wget, done/wantOverlay/wgLink: pre-existing state, limit: clock seconds to stop at }
 */
function run(sc) {
  const root = mkdtempSync(join(tmpdir(), 'netinv-bs-'));
  const bin = join(root, 'bin'), st = join(root, 'state'), etc = join(root, 'etc');
  for (const d of [bin, st, join(etc, 'netinv'), join(etc, 'initd'), join(root, 'tmp')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(st, 'clock'), '0');
  writeFileSync(join(st, 'uci'), sc.apn ? `network.modem_0001=interface\nnetwork.modem_0001.apn=${sc.apn}\n` : '');
  writeFileSync(join(st, 'fetch'), (sc.fetch || []).join('\n') + '\n');
  writeFileSync(join(st, 'routes'), Object.entries(sc.routeAt || {}).map(([a, t]) => `${a} ${t}`).join('\n') + '\n');
  writeFileSync(join(st, 'limit'), String(sc.limit || 7200));
  writeFileSync(join(root, 'serial'), 'xx GL-TESTUNIT1 yy');
  if (sc.done) writeFileSync(join(etc, 'netinv', 'done'), '');
  if (sc.wantOverlay) writeFileSync(join(etc, 'netinv', 'want-overlay'), '1');
  if (sc.wgLink) writeFileSync(join(st, 'wglink'), '1');
  if (sc.wgLive) writeFileSync(join(st, 'wglive'), '1');

  const S = st;
  const stub = (name, body) => { writeFileSync(join(bin, name), `#!${BUSYBOX} ash\nS=${S}\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  // A clock that only moves when the script sleeps; past the limit, end the run (the script never
  // exits on its own when it cannot succeed — that is the point).
  stub('sleep', 'c=$(cat $S/clock); c=$((c + $1)); echo $c > $S/clock; [ $c -ge $(cat $S/limit) ] && { echo LIMIT >> $S/events; kill -TERM $PPID; exit 1; }; exit 0');
  stub('logger', 'shift 2; echo "$(cat $S/clock) $*" >> $S/log');
  stub('uci', `[ "$1" = "-q" ] && shift
case "$1" in
  get) v=$(grep "^$2=" $S/uci | tail -1 | cut -d= -f2-); [ -n "$v" ] && { echo "$v"; exit 0; }; grep -q "^$2\\." $S/uci && exit 0; exit 1 ;;
  set) k=\${2%%=*}; v=\${2#*=}; v=\${v#\\'}; v=\${v%\\'}; grep -v "^$k=" $S/uci > $S/uci.n; echo "$k=$v" >> $S/uci.n; mv $S/uci.n $S/uci; [ "\${k##*.}" = apn ] && echo "apnset $v $(cat $S/clock)" >> $S/events; exit 0 ;;
  commit) exit 0 ;;
esac; exit 0`);
  // Default route exists once the clock has passed the time listed for the CURRENT apn, counted from
  // when that APN was set.
  stub('ip', `if [ "$1" = route ]; then
  apn=$(grep '^network.modem_0001.apn=' $S/uci | tail -1 | cut -d= -f2-)
  t=$(grep "^$apn " $S/routes | cut -d' ' -f2); [ -n "$t" ] || exit 0
  since=$(grep "^apnset $apn " $S/events 2>/dev/null | tail -1 | cut -d' ' -f3); [ -n "$since" ] || since=0
  [ $(( $(cat $S/clock) - since )) -ge "$t" ] && echo "default via 10.0.0.1 dev rmnet_mhi0"
  exit 0
fi
if [ "$1" = link ]; then [ -f $S/wglink ] && exit 0; exit 1; fi
exit 0`);
  stub('wget', `out=; for a in "$@"; do case "$prev" in -O) out=$a;; esac; prev=$a; done
echo "wget $*" >> $S/events
r=$(head -1 $S/fetch); sed -i 1d $S/fetch
case "$r" in
  ok-applies) printf '#!/bin/sh\\nexit 0\\n' > "$out" ;;
  ok-rollback) printf '#!/bin/sh\\nexit 1\\n' > "$out" ;;
  refuse) echo '# refused: management tunnel is live' > "$out" ;;
  *) exit 1 ;;
esac; exit 0`);
  stub('dd', `cat ${join(root, 'serial')}`);
  // A live tunnel handshook "now" (real clock: the script compares against date +%s).
  stub('wg', '[ -f $S/wglive ] && printf "HUBKEY\\t%s\\n" "$(date +%s)"; exit 0');
  writeFileSync(join(etc, 'initd', 'network'), `#!${BUSYBOX} ash\necho "netreload $(cat ${S}/clock)" >> ${S}/events\n`);
  writeFileSync(join(etc, 'initd', 'netinv-provision'), `#!${BUSYBOX} ash\necho "svc $1" >> ${S}/events\n`);
  chmodSync(join(etc, 'initd', 'network'), 0o755); chmodSync(join(etc, 'initd', 'netinv-provision'), 0o755);

  const script = fetchSrc
    .replaceAll('/etc/init.d/', join(etc, 'initd') + '/')
    .replaceAll('/etc/netinv', join(etc, 'netinv'))
    .replaceAll('/tmp/netinv-stage2.sh', join(root, 'tmp', 'stage2.sh'))
    .replace(/^#!.*$/m, '');
  writeFileSync(join(root, 'fetch.sh'), script);

  const r = spawnSync(BUSYBOX, ['ash', join(root, 'fetch.sh')], {
    env: { PATH: `${bin}:${join(root, 'busybin')}:/usr/bin:/bin`, HOME: root }, timeout: 30000, encoding: 'utf8'
  });
  // Let the backgrounded "stop my own service" fire before reading state.
  spawnSync('sleep', ['2.5']);
  const read = (f) => (existsSync(join(S, f)) ? readFileSync(join(S, f), 'utf8') : '');
  const out = {
    code: r.status, signal: r.signal, stderr: r.stderr,
    log: read('log'), events: read('events'), clock: Number(read('clock')),
    done: existsSync(join(etc, 'netinv', 'done'))
  };
  rmSync(root, { recursive: true, force: true });
  return out;
}
const apnsSet = (e) => e.events.split('\n').filter((l) => l.startsWith('apnset')).map((l) => l.split(' ')[1]);
const fetches = (e) => e.events.split('\n').filter((l) => l.startsWith('wget')).length;

// 1. The v8 reset, replayed: correct APN already set, modem needs ~100 s to register.
{
  const e = run({ apn: 'apn_a', routeAt: { apn_a: 100 }, fetch: ['ok-applies'] });
  ok(e.code === 0 && e.done, 'slow registration on the configured APN: provisions and exits 0');
  ok(apnsSet(e).length === 0, `and never touches the APN while the modem registers (it rotated away at 25 s on v8); set: [${apnsSet(e)}]`);
}

// 2. Wrong APN after a reset: rotates to the one that works.
{
  const e = run({ apn: '', routeAt: { apn_b: 10 }, fetch: ['ok-applies'] });
  ok(e.done && apnsSet(e)[apnsSet(e).length - 1] === 'apn_b', `no APN set: rotates until one gives a route (${apnsSet(e).join(' > ')})`);
}

// 3. The platform is unreachable for a while: never gives up, backs off, then provisions.
{
  const e = run({ apn: 'apn_a', routeAt: { apn_a: 0 }, fetch: ['fail', 'fail', 'fail', 'ok-applies'] });
  ok(e.done && fetches(e) === 4, 'fetch failures are retried until one works');
  ok(/retrying in 60s|fetch failed/.test(e.log), 'with backoff between attempts');
}

// 4. A refusal (e.g. "tunnel is live") backs off hard rather than spinning.
{
  const e = run({ apn: 'apn_a', routeAt: { apn_a: 0 }, fetch: ['refuse', 'ok-applies'] });
  ok(e.done && /platform refused/.test(e.log), 'a refusal is logged, then retried');
  ok(e.clock >= 300, `after a long back-off (${e.clock}s), so a refused unit does not hammer the server`);
}

// 5. Stage 2 rolls itself back: not marked done, fetched again.
{
  const e = run({ apn: 'apn_a', routeAt: { apn_a: 0 }, fetch: ['ok-rollback', 'ok-applies'] });
  ok(e.done && fetches(e) === 2 && /rolled back/.test(e.log), 'a rolled-back stage 2 is never marked done; the next attempt is');
}

// 6. Already provisioned and healthy: does nothing at all.
{
  const e = run({ apn: 'apn_a', routeAt: { apn_a: 0 }, done: true, wantOverlay: true, wgLink: true, fetch: ['ok-applies'] });
  ok(e.code === 0 && fetches(e) === 0 && apnsSet(e).length === 0, 'provisioned with a live overlay: exits without fetching or touching the modem');
}

// 7. Provisioned, but the overlay is gone: heals itself.
{
  const e = run({ apn: 'apn_a', routeAt: { apn_a: 0 }, done: true, wantOverlay: true, wgLink: false, fetch: ['ok-applies'] });
  ok(fetches(e) === 1 && e.done, 'done-file present but the tunnel is gone: re-provisions instead of sitting dark');
}

// 8. No WAN, ever: still trying after two simulated hours, with bounded back-off.
{
  const e = run({ apn: '', routeAt: {}, fetch: [], limit: 7200 });
  ok(/LIMIT/.test(e.events) && !e.done, 'with no WAN at all it is still trying after 2 h (it used to exit after one pass)');
  ok(/retrying in 300s/.test(e.log) && !/retrying in 600s/.test(e.log), 'back-off caps at 5 minutes');
}

// 9. Success stops its own service, so procd does not respawn a finished script into a crash loop.
{
  const e = run({ apn: 'apn_a', routeAt: { apn_a: 0 }, fetch: ['ok-applies'] });
  ok(/svc stop/.test(e.events), 'on success it stops the provisioning service (no "crash loop" on every boot)');
  ok(fetches(e) === 1 && /--post-data=token=TOK/.test(e.events) && !/\?token=/.test(e.events), 'the token goes in the POST body, never the URL');
}

// 10. A keep-settings upgrade drops the done marker but keeps the tunnel: must not ask again.
{
  const e = run({ apn: 'apn_a', routeAt: { apn_a: 0 }, wgLink: true, wgLive: true, fetch: ['refuse', 'refuse', 'refuse'] });
  ok(fetches(e) === 0 && e.done, 'no done marker but a live tunnel: marks itself provisioned without fetching (v9 asked forever)');
  ok(/svc stop/.test(e.events), 'and stops its service');
}

// 11. Tunnel interface present but not handshaking: that is NOT provisioned; it must fetch.
{
  const e = run({ apn: 'apn_a', routeAt: { apn_a: 0 }, wgLink: true, wgLive: false, fetch: ['ok-applies'] });
  ok(fetches(e) === 1 && e.done, 'a tunnel interface with no handshake does not count as managed');
}

// 12. Finishing turns the vendor cloud off last; the forever-running watch service keeps it off.
{
  ok(/finish_ok\(\) \{\n  # Last word[^\n]*\n  netinv_disable_cloud/.test(fetchSrc), 'provisioning turns the vendor cloud off as its last act (v10 left it running after a reset)');
  const watch = full.split("cat > /etc/netinv/wgwatch.sh <<'NETINV_WGWATCH'\n")[1].split('\nNETINV_WGWATCH\n')[0];
  ok(/\n  cloud_off\n  trim_log\n  sleep 60/.test(watch), 'and the watch service re-asserts it every minute, forever');
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
