#!/bin/sh
# netinv onboarding — one command on a router that joins it to the platform.
#
# Run this ON THE ROUTER. It reports this unit's identity to the platform, which adds it to
# inventory, allocates its WireGuard overlay address, adds the peer to the hub, and emails a
# success or failure notice to whoever is configured to receive them.
#
# On a STOCK unit (our fetch script is not installed) it then downloads the current fleet image
# and flashes without keeping vendor settings. That only happens because a person is at this SSH
# session. A unit that already runs our bootstrap is not re-flashed — it just fetches its
# configuration. The server never pushes a flash on its own.
#
# Usage, pasted into a router shell:
#   sh /tmp/netinv-enroll.sh
#
# Or as a true one-liner, where TOKEN is filled in per deployment:
#   wget -qO- 'https://management.geekitek.com/enroll.sh?token=TOKEN' | sh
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
FW=$(sed -n '1p' /etc/glversion 2>/dev/null || true)

# Modem identity. Quectel is 2c7c; the others are Sierra, Telit and Huawei, which show up on
# some GL builds. A missing modem must not abort enrollment — set -e is on.
BUS=''
for d in /sys/bus/usb/devices/*; do
  [ -f "$d/idVendor" ] || continue
  case $(cat "$d/idVendor" 2>/dev/null) in
    2c7c|1199|1bc7|12d1) BUS=$(basename "$d"); break;;
  esac
done
atq() {
  [ -n "$BUS" ] || return 0
  command -v gl_modem >/dev/null 2>&1 || return 0
  gl_modem -B "$BUS" AT "$1" 2>/dev/null | tr -d '\r' || true
}
IMEI=$(atq AT+GSN | grep -Eo '[0-9]{15}' | head -1 || true)
ICCID=$(atq AT+QCCID | grep -Eo '[0-9]{18,22}' | head -1 || true)
PHONE=$(atq AT+CNUM | grep -Eo '\+?[0-9]{10,15}' | head -1 || true)
IMSI=$(atq AT+CIMI | grep -Eo '[0-9]{14,15}' | head -1 || true)
CARRIER=$(atq 'AT+COPS?' | sed -n 's/.*"\([^"]*\)".*/\1/p' | head -1 || true)
MODEM=$(atq ATI | grep -Eo 'RM[0-9]+[A-Z-]*|EC[0-9]+|EG[0-9]+|EM[0-9]+|ME[0-9]+' | head -1 || true)
log "serial=$SERIAL mac=$MAC model=$MODEL fw=$FW"
log "imei=$IMEI iccid=$ICCID phone=$PHONE imsi=$IMSI carrier=$CARRIER modem=$MODEM"

# --- reach the platform -----------------------------------------------------------------------
# A unit that cannot resolve or route here will otherwise sit silently. Fail loudly and early.
if ! uclient-fetch -q -O /dev/null "$BASE/" 2>/dev/null; then
  log "FATAL: cannot reach $BASE — check the WAN before onboarding"
  exit 1
fi

# --- enroll -----------------------------------------------------------------------------------
# --post-data with urlencoded fields: the platform reads the same fields from query or body, and a
# POST keeps the serial out of access logs where a customer might see it.
# Model strings contain spaces ("GL.iNet GL-XE3000"). Encode the few characters that would
# break the form body; serial and MAC never have them.
enc() { printf '%s' "$1" | sed 's/%/%25/g; s/ /%20/g; s/+/%2B/g; s/&/%26/g'; }
RESP=$(uclient-fetch -q -O - \
  --post-data "serial=$SERIAL&mac=$(enc "$MAC")&model=$(enc "$MODEL")&platform=openwrt&fw=$(enc "$FW")&imei=$(enc "$IMEI")&iccid=$(enc "$ICCID")&phone=$(enc "$PHONE")&imsi=$(enc "$IMSI")&carrier=$(enc "$CARRIER")&modem=$(enc "$MODEM")" \
  "$BASE/provision/onboard?token=$TOKEN" 2>/dev/null) || {
    log "FATAL: enrollment request failed"
    exit 1
  }

echo "$RESP"
case "$RESP" in
  *'"ok":true'*) log "enrolled and provisioned" ;;
  *) log "FATAL: platform reported failure (see the response above)"; exit 1 ;;
esac

# --- already our image: fetch config. stock: flash, then the bootstrap does the rest ---------
# Order: enroll already happened above. Fetching before enroll gets a 404.
# Never flash a unit that already has our bootstrap. A factory-reset of our image recreates
# fetch.sh on its own; re-running this command there must not wipe it.
if [ -x /etc/netinv/fetch.sh ]; then
  rm -f /etc/netinv/done
  sh /etc/netinv/fetch.sh || log "configuration fetch did not complete; it will retry"
else
  SHA=$(printf '%s' "$RESP" | sed -n 's/.*"image_sha256":"\([a-f0-9][a-f0-9]*\)".*/\1/p')
  if [ -z "$SHA" ]; then
    log "FATAL: enrolled, but no fleet image is published. Not flashing."
    exit 1
  fi
  log "stock firmware — downloading fleet image"
  rm -f /tmp/netinv-flash.bin
  uclient-fetch -q -O /tmp/netinv-flash.bin \
    --post-data "token=$TOKEN" \
    "$BASE/provision/firmware" || {
      log "FATAL: image download failed"
      exit 1
    }
  GOT=$(sha256sum /tmp/netinv-flash.bin | awk '{print $1}')
  if [ "$GOT" != "$SHA" ]; then
    log "FATAL: image hash mismatch (got $GOT)"
    rm -f /tmp/netinv-flash.bin
    exit 1
  fi
  # Validate before writing. A rejected image must not be handed to a real upgrade.
  sysupgrade -T /tmp/netinv-flash.bin || {
    log "FATAL: image rejected by sysupgrade -T"
    exit 1
  }
  log "flashing now. This SSH session will drop. After reboot the unit provisions itself as the Spark name from the response above."
  sysupgrade -n /tmp/netinv-flash.bin
  log "FATAL: sysupgrade returned without rebooting"
  exit 1
fi

# --- report ----------------------------------------------------------------------------------
# Enrollment already emailed the platform-side result. This is the on-screen confirmation for
# whoever is standing at the router.
log "done. management address:"
ip -brief addr show wg_mgmt 2>/dev/null || log "  (overlay not up yet — check the fetch step above)"
