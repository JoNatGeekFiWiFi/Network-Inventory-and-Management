#!/bin/sh
# netinv onboarding — one command on a router that joins it to the platform.
#
# Run this ON THE ROUTER. It reports this unit's identity to the platform, which adds it to
# inventory, allocates its WireGuard overlay address, adds the peer to the hub, and emails a
# success or failure notice to whoever is configured to receive them.
#
# What this deliberately does NOT do: flash firmware. Re-imaging is out of band (see
# docs/firmware-builds.md); a push that goes wrong at a customer's house is not recoverable
# remotely. The platform reports which image the unit should be running.
#
# Usage, pasted into a router shell:
#   sh /tmp/netinv-enroll.sh
#
# Or as a true one-liner, where THIS_HOST/get-token are filled in per deployment:
#   wget -qO- 'https://management.geekitek.com/provision/enroll.sh?token=TOKEN' | sh
#
# Order matters: enroll FIRST (inventory + keys + hub), THEN fetch the configuration. A unit that
# fetches before it is in inventory gets a 404 and has nothing to retry with.

set -e
BASE='https://management.geekitek.com'
TOKEN='__TOKEN__'

log() { echo "netinv: $*"; }

# --- identity ---------------------------------------------------------------------------------
# The serial is not at a fixed offset: /dev/mmcblk0p3 also holds MACs, a ddns name, a backup serial
# and manufacturing test strings, so extract by pattern rather than guessing an offset. This is the
# same derivation the ROM bootstrap uses, so both produce the SAME identity for one unit — two
# different ids for one router is two inventory rows and two overlay addresses.
SERIAL=$(dd if=/dev/mmcblk0p3 bs=1 count=4096 2>/dev/null | tr -c '0-9A-Za-z_.-' '\n' | grep -Eo 'GL-[0-9A-Za-z]{6,}' | head -1)
[ -n "$SERIAL" ] || SERIAL=$(cat /sys/class/net/br-lan/address 2>/dev/null | tr -d ':')
[ -n "$SERIAL" ] || { log "FATAL: no identity available on this unit"; exit 1; }

MAC=$(cat /sys/class/net/br-lan/address 2>/dev/null || echo '')
MODEL=$(cat /tmp/sysinfo/model 2>/dev/null || echo '')
log "serial=$SERIAL mac=$MAC model=$MODEL"

# --- reach the platform -----------------------------------------------------------------------
# A unit that cannot resolve or route here will otherwise sit silently. Fail loudly and early.
if ! uclient-fetch -q -O /dev/null "$BASE/" 2>/dev/null; then
  log "FATAL: cannot reach $BASE — check the WAN before onboarding"
  exit 1
fi

# --- enroll -----------------------------------------------------------------------------------
# --post-data with urlencoded fields: the platform reads the same fields from query or body, and a
# POST keeps the serial out of access logs where a customer might see it.
RESP=$(uclient-fetch -q -O - \
  --post-data "serial=$SERIAL&mac=$MAC&model=$MODEL" \
  "$BASE/provision/onboard?token=$TOKEN" 2>/dev/null) || {
    log "FATAL: enrollment request failed"
    exit 1
  }

echo "$RESP"
case "$RESP" in
  *'"ok":true'*) log "enrolled and provisioned" ;;
  *) log "FATAL: platform reported failure (see the response above)"; exit 1 ;;
esac

# --- apply the configuration ------------------------------------------------------------------
# Now that the platform knows this unit and has given it an overlay address, fetch and apply.
# Clear the done marker first: onboarding is explicitly a request to (re)apply, so a stale marker
# from an earlier run must not short-circuit this.
rm -f /etc/netinv/done
if [ -x /etc/netinv/fetch.sh ]; then
  sh /etc/netinv/fetch.sh || log "configuration fetch did not complete; it will retry"
else
  log "no /etc/netinv/fetch.sh on this unit — it is not an image we built; enroll only"
fi

# --- report ----------------------------------------------------------------------------------
# Enrollment already emailed the platform-side result. This is the on-screen confirmation for
# whoever is standing at the router.
log "done. management address:"
ip -brief addr show wg_mgmt 2>/dev/null || log "  (overlay not up yet — check the fetch step above)"
