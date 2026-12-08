#!/bin/sh
# netinv-wgwatch — keep the management tunnel alive without a reboot.
#
# THE FAILURE THIS EXISTS FOR
# ---------------------------
# After a factory reset the unit came back with working internet and no management path, twice in a
# row, and only a power cycle fixed it. Measured 2026-12-08: config fetch 200 at 04:22, ack 200 at
# 04:22:11, then no WireGuard handshake for 20+ minutes while LAN and internet were fine.
#
# The cause is the endpoint being a HOSTNAME. netifd resolves it ONCE when the interface comes up.
# A reset creates that interface moments after the modem re-registers, which is exactly when DNS may
# not answer yet. The peer then has no endpoint, persistent-keepalive has nowhere to go, and the
# tunnel never handshakes.
#
# WHY IT DOES NOT JUST `wg set ... endpoint`
# ------------------------------------------
# Measured on the lab unit: netifd REASSERTS the endpoint within ~2 seconds, so a bare `wg set` is
# overwritten and the watchdog would fight netifd forever and lose. And `ifdown/ifup` left the
# interface without an endpoint at all when DNS was not answering.
#
# So the durable fix is applied to CONFIGURATION, not to the live peer: once the hostname resolves,
# the endpoint is written into uci as an IP literal. netifd then reasserts a correct, resolvable
# value on every reload and every boot. After that the tunnel cannot lose its endpoint to a DNS
# failure, ever.
#
# SAFETY
# ------
# It acts ONLY when the handshake is already stale, so it cannot disturb a working tunnel. It never
# tears the interface down unless every gentler step has failed, because that interface is the only
# way into the unit.
IF=wg_mgmt
IDLE_LIMIT=180
CYCLE_AFTER=6
LOG=/etc/netinv/wgwatch.log

mkdir -p /etc/netinv
log() { echo "$(date -u +%FT%TZ) $*" >> "$LOG" 2>/dev/null; }

trim_log() {
  [ -f "$LOG" ] || return 0
  [ "$(wc -c < "$LOG" 2>/dev/null || echo 0)" -gt 131072 ] && mv "$LOG" "$LOG.1"
}

resolve_host() {
  h=$1
  a=$(resolveip -t 5 "$h" 2>/dev/null | head -1)
  [ -n "$a" ] && { echo "$a"; return 0; }
  a=$(nslookup "$h" 2>/dev/null | awk '/^Address [0-9]+:/{print $3; exit}')
  [ -n "$a" ] && { echo "$a"; return 0; }
  return 1
}

fails=0
log "watchdog started (iface=$IF idle_limit=${IDLE_LIMIT}s)"

while :; do
  peer=$(uci -q get network.netinv_wg_hub.public_key 2>/dev/null)
  # endpoint_dns is the ORIGINAL hostname, kept so the hub can be re-resolved. endpoint_host holds
  # whatever netifd is actually using, which may already be an IP literal.
  host=$(uci -q get network.netinv_wg_hub.endpoint_dns 2>/dev/null)
  [ -n "$host" ] || host=$(uci -q get network.netinv_wg_hub.endpoint_host 2>/dev/null)
  port=$(uci -q get network.netinv_wg_hub.endpoint_port 2>/dev/null)
  [ -n "$port" ] || port=51820

  if [ -n "$peer" ] && [ -n "$host" ] && ip link show "$IF" >/dev/null 2>&1; then
    hs=$(wg show "$IF" latest-handshakes 2>/dev/null | awk -v k="$peer" '$1==k{print $2}')
    now=$(date +%s)
    age=999999
    [ -n "$hs" ] && [ "$hs" != "0" ] && age=$(( now - hs ))

    if [ "$age" -gt "$IDLE_LIMIT" ]; then
      fails=$((fails + 1))

      # Step 1: re-resolve and persist the result into CONFIG, not just the live peer.
      #
      # Measured on the lab unit: netifd REEASSERTS endpoint_host within ~2 seconds, so a bare
      # `wg set ... endpoint` is overwritten and a watchdog that did only that would fight netifd
      # forever and lose. Writing uci means netifd reasserts a CORRECT value on every reload and
      # every boot, which removes the DNS dependency from the boot path entirely.
      ipaddr=$(resolve_host "$host")
      if [ -n "$ipaddr" ]; then
        current=$(uci -q get network.netinv_wg_hub.endpoint_host 2>/dev/null)
        if [ "$current" != "$ipaddr" ]; then
          uci set network.netinv_wg_hub.endpoint_host="$ipaddr" 2>/dev/null
          uci commit network 2>/dev/null
          log "handshake idle ${age}s - endpoint_host $current -> $ipaddr (attempt $fails)"
        else
          log "handshake idle ${age}s - endpoint already $ipaddr, reasserting (attempt $fails)"
        fi
        ifup "$IF" >/dev/null 2>&1
        # Nudge the handshake so recovery does not wait for the next keepalive tick.
        wg set "$IF" peer "$peer" persistent-keepalive 25 2>/dev/null
      else
        # DNS not answering IS the failure this exists to survive. Say so and retry.
        log "handshake idle ${age}s - cannot resolve $host yet (attempt $fails)"
      fi

      # Step 2, last resort: the interface itself is wedged. Cycling is still better than waiting
      # for somebody to drive to the site.
      if [ "$fails" -ge "$CYCLE_AFTER" ]; then
        log "still no handshake after $fails attempts - cycling $IF"
        ifdown "$IF" >/dev/null 2>&1
        sleep 3
        ifup "$IF" >/dev/null 2>&1
        sleep 10
        fails=0
      fi
    else
      [ "$fails" -ne 0 ] && log "handshake OK again (${age}s) after $fails attempt(s)"
      fails=0
    fi
  fi

  trim_log
  sleep 60
done
