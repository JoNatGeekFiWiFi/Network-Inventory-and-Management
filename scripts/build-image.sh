#!/bin/sh
# Build a netinv XE3000 firmware image: vendor base + our ROM bootstrap.
#
# The bootstrap lands in /etc/uci-defaults/99-netinv inside the ROM squashfs, so a factory reset
# makes it reappear and re-run. It carries no credentials; everything secret is fetched over HTTPS
# at first boot.
#
# Run on the hub (it has unsquashfs/mksquashfs). Produces /mnt/netinv-data/firmware/netinv-<tag>.bin
# and prints the sha256 to publish with it.
#
# Usage: build-image.sh <tag> [bootstrap-file]
#   tag              e.g. v6
#   bootstrap-file   defaults to /opt/netinv/build/99-netinv (generated from the served code)
set -e

TAG="${1:?usage: build-image.sh <tag> [bootstrap-file]}"
BS="${2:-/opt/netinv/build/99-netinv}"
BASE="${BASE_IMAGE:-/mnt/netinv-data/firmware/_base/vendor-xe3000.bin}"
OUTDIR=/mnt/netinv-data/firmware
# NOT /tmp: on this host /tmp is a 3.8 G tmpfs, and unpacking a 63 MB image plus repacking a
# squashfs needs well over 1 GB. Measured: the first v7 build died with "No space left on device"
# while / had 134 G free. Work on real disk.
WORK="${WORK_DIR:-/var/tmp/imgbuild-$TAG}"

[ -f "$BASE" ] || { echo "FATAL: base image not found: $BASE"; exit 1; }
# The vendor base must be the exact file we qualified. A wrong or tampered base builds cleanly and
# flashes cleanly, so check it before anything else. The expected hash comes from BASE_SHA256 or a
# sidecar file next to the base (<base>.sha256, first field).
WANT="${BASE_SHA256:-$( [ -f "$BASE.sha256" ] && awk '{print $1; exit}' "$BASE.sha256" )}"
[ -n "$WANT" ] || { echo "FATAL: no expected sha256 for the base (set BASE_SHA256 or create $BASE.sha256)"; exit 1; }
GOT=$(sha256sum "$BASE" | awk '{print $1}')
[ "$GOT" = "$WANT" ] || { echo "FATAL: base image sha256 $GOT does not match the expected $WANT"; exit 1; }
[ -f "$BS" ]   || { echo "FATAL: bootstrap not found: $BS"; exit 1; }

# The bootstrap must be a clean shell script: it is sourced by busybox, and a syntax error there
# is a router that never takes its configuration.
sh -n "$BS" || { echo "FATAL: bootstrap fails sh -n"; exit 1; }
# Guard the one change that caused a fleet-wide outage: kmwan supervises the cellular uplink.
if grep -qE "kmwan\.global\.enable='?0'?|/etc/init\.d/kmwan (stop|disable)" "$BS"; then
  echo "FATAL: bootstrap disables kmwan — that kills the cellular uplink minutes after boot"; exit 1
fi

rm -rf "$WORK"; mkdir -p "$WORK"
cd "$WORK"

echo "[1/6] unpacking base image"
tar -xf "$BASE"
ROOT=sysupgrade-glinet_gl-xe3000/root
unsquashfs -q -d rootfs "$ROOT" >/dev/null

echo "[2/6] installing bootstrap"
BEFORE=$(unsquashfs -l "$ROOT" 2>/dev/null | grep -c . || true)
# No /etc/netinv in ROM any more: the bootstrap creates it before writing into it. It used to be made
# here, which hid a bug (the bootstrap wrote there before creating it) and added a second entry.
# When building on a base that already carries a bootstrap (e.g. the previous release), this is a
# replace rather than an add, so the entry count stays the same. Both are valid; the check below
# verifies the CONTENT, which is what actually matters.
HAD_BS=0
[ -f rootfs/etc/uci-defaults/99-netinv ] && HAD_BS=1
cp "$BS" rootfs/etc/uci-defaults/99-netinv
chmod 755 rootfs/etc/uci-defaults/99-netinv

echo "[3/6] repacking squashfs (xz, 256K blocks — must match the vendor)"
mksquashfs rootfs newroot -comp xz -b 262144 -noappend -no-progress -quiet

echo "[4/6] rebuilding the tar with the vendor's member names"
mkdir -p out/sysupgrade-glinet_gl-xe3000
cp sysupgrade-glinet_gl-xe3000/CONTROL sysupgrade-glinet_gl-xe3000/kernel out/sysupgrade-glinet_gl-xe3000/
cp newroot out/sysupgrade-glinet_gl-xe3000/root
( cd out && tar --format=gnu --owner=0 --group=0 --sort=name -cf "$OUTDIR/netinv-$TAG.bin" sysupgrade-glinet_gl-xe3000 )

echo "[5/6] verifying the injected file survived packaging"
tar -xOf "$OUTDIR/netinv-$TAG.bin" sysupgrade-glinet_gl-xe3000/root > "$WORK"/vroot
unsquashfs -l "$WORK"/vroot 2>/dev/null | grep -q "etc/uci-defaults/99-netinv" \
  || { echo "FATAL: 99-netinv missing from the packaged image"; exit 1; }
# It must be byte-identical to what we generated, not a stale copy from the base.
unsquashfs -q -f -d "$WORK"/vchk "$WORK"/vroot "etc/uci-defaults/99-netinv" >/dev/null 2>&1
cmp -s "$WORK/vchk/etc/uci-defaults/99-netinv" "$BS" \
  || { echo "FATAL: packaged bootstrap differs from the one generated"; exit 1; }
AFTER=$(unsquashfs -l "$WORK"/vroot 2>/dev/null | grep -c . || true)

echo "[6/6] done"
SIZE=$(stat -c %s "$OUTDIR/netinv-$TAG.bin")
SHA=$(sha256sum "$OUTDIR/netinv-$TAG.bin" | awk '{print $1}')
echo "image:  $OUTDIR/netinv-$TAG.bin"
echo "bytes:  $SIZE"
echo "sha256: $SHA"
# The app runs as netinv and serves this file. A root-only mode makes existsSync fail, and enroll
# then says the image is not on disk and refuses to flash. Measured 2026-12-08 on v11.
if chgrp netinv "$OUTDIR" "$OUTDIR/netinv-$TAG.bin" 2>/dev/null; then
  chmod 750 "$OUTDIR"
  chmod 640 "$OUTDIR/netinv-$TAG.bin"
else
  echo "WARN: could not grant netinv read on the image; enroll will not be able to flash it"
fi
echo "entries: $BEFORE -> $AFTER (expect +1 for a new bootstrap, +0 when replacing)"
if [ "$HAD_BS" = "1" ] && [ "$BEFORE" != "$AFTER" ]; then
  echo "FATAL: base already had a bootstrap but the entry count changed"; exit 1
fi
if [ "$HAD_BS" = "0" ] && [ "$AFTER" != "$((BEFORE + 1))" ]; then
  echo "FATAL: expected exactly one new entry, got $BEFORE -> $AFTER"; exit 1
fi
echo "bootstrap sha256: $(sha256sum "$BS" | awk '{print $1}')"
# Two people repacking the same base with different squashfs tools get different bytes. Record the
# tool alongside the hashes so an image can be reproduced, or its difference explained.
echo "base sha256: $GOT"
echo "mksquashfs: $(mksquashfs -version 2>&1 | head -1)"
{ echo "tag=$TAG"; echo "image_sha256=$SHA"; echo "base_sha256=$GOT"; echo "bootstrap_sha256=$(sha256sum "$BS" | awk '{print $1}')";
  echo "mksquashfs=$(mksquashfs -version 2>&1 | head -1)"; echo "built=$(date -u +%FT%TZ)"; } > "$OUTDIR/netinv-$TAG.manifest"
rm -f "$WORK/vroot"; rm -rf "$WORK/vchk"
