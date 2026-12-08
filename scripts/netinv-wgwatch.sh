#!/bin/sh
# netinv-wgwatch — keep the management tunnel alive without a reboot.
#
# WHY THIS EXISTS
# ---------------
# The overlay's endpoint is a HOSTNAME (management.geekitek.com), which netifd resolves ONCE when
# the interface comes up. After a factory reset the interface is created by stage 2 at a moment
# when the modem has just re-registered and DNS may not answer yet: the peer then comes up with no
# resolved endpoint, persistent-keepalive has nowhere to send, and the tunnel never handshakes.
#
# Measured on the lab unit, 2026-12-08: reset at 04:18, config fetched 200 at 04:22, ack 200 at
# 04:22 — and then no handshake for 20+ minutes while the LAN and internet worked fine. The unit's
# public IP had also moved three times that hour (97.182.213.116 -> 97.202.189.58 -> 97.195.60.97).
# Only a power cycle brought it back, which is a truck roll at a customer's house.
#
# So: watch the handshake. If it goes stale, re-resolve the endpoint and re-point the peer. That is
# the same thing a reboot does, minus the reboot.
#
# SAFETY
# ------
# It acts ONLY when the handshake is already stale, so it cannot disturb a working tunnel. It
# re-points the endpoint in place rather than tearing the interface down, because the interface is
# our only way in. The interface cycle is a last resort after repeated failures.
#
# It logs to /etc/netinv/wgwatch.log on the overlay, so the evidence survives the reboot it exists
# to avoid.

IF=wg_mgmt
IDLE_LIMIT=180          # seconds without a handshake before acting
CYCLE_AFTER=5           # consecutive failed refreshes before cycling the interface
LOG=/etc/netinv/wgwatch.log

mkdir -p /etc/netinv
log() { echo "$(date -u +%FT%TZ) $*" >> "$LOG" 2>/dev/null; }

# Keep the log from growing without bound on a device we may not see for a year.
trim_log() {
  [ -f "$LOG" ] || return 0
  [ "$(wc -c < "$LOG" 2>/dev/null || echo 0)" -gt 131072 ] && mv "$LOG" "$LOG.1"
}

resolve_host() {
  # Two mechanisms because availability varies by build; first one that yields an IPv4 wins.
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
  host=$(uci -q get network.netinv_wg_hub.endpoint_host 2>/dev/null)
  port=$(uci -q get network.netinv_wg_hub.endpoint_port 2>/dev/null)
  [ -n "$port" ] || port=51820

  if [ -n "$peer" ] && [ -n "$host" ] && ip link show "$IF" >/dev/null 2>&1; then
    hs=$(wg show "$IF" latest-handshakes 2>/dev/null | awk -v k="$peer" '$1==k{print $2}')
    now=$(date +%s)
    age=999999
    [ -n "$hs" ] && [ "$hs" != "0" ] && age=$(( now - hs ))

    if [ "$age" -gt "$IDLE_LIMIT" ]; then
      ipaddr=$(resolve_host "$host")
      if [ -n "$ipaddr" ]; then
        # Re-point the peer. Using the resolved ADDRESS rather than the hostname means the value
        # WireGuard holds can never be stale again until the hub's address changes.
        if wg set "$IF" peer "$peer" endpoint "$ipaddr:$port" 2>/dev/null; then
          fails=$((fails + 1))
          log "handshake idle ${age}s — endpoint re-pointed to $ipaddr:$port (attempt $fails)"
          # Nudge the handshake instead of waiting for the next keepalive tick.
          wg set "$IF" peer "$peer" persistent-keepalive 25 2>/dev/null
        else
          fails=$((fails + 1))
          log "handshake idle ${age}s — wg set failed (attempt $fails)"
        fi

        if [ "$fails" -ge "$CYCLE_AFTER" ]; then
          # Last resort: the interface itself is wedged. Cycling it is still better than waiting
          # for somebody to drive to the site, and ifup always runs afterwards.
          log "no handshake after $fails refreshes — cycling $IF"
          ifdown "$IF" >/dev/null 2>&1
          sleep 2
          ifup "$IF" >/dev/null 2>&1
          sleep 5
          fails=0
        fi
      else
        # DNS not answering is itself the failure this exists to survive. Say so and retry.
        log "handshake idle ${age}s — cannot resolve $host yet"
      fi
    else
      [ "$fails" -ne 0 ] && log "handshake recovered (${age}s) after $fails attempt(s)"
      fails=0
    fi
  fi

  trim_log
  sleep 60
done
