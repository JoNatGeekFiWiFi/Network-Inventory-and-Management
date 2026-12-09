# Firmware builds: what we make and how

**Status:** proven on hardware 2026-12-05, and now a script: `scripts/build-image.sh`.

```sh
scripts/build-image.sh v6                  # writes /mnt/netinv-data/firmware/netinv-v6.bin
BASE_IMAGE=/path/to/base.bin scripts/build-image.sh v7 /path/to/99-netinv
```

It verifies before reporting success: the bootstrap must pass `sh -n`, must not disable kmwan, and
the packaged copy must be byte-identical to the one generated (not a stale one from the base).

The XE3000/KAT-K500A fleet runs **GL.iNet's own XE3000 image with our bootstrap baked into the
ROM squashfs**. Not an upstream OpenWrt build: the 5G modem is driven by a vendor kernel module
(`pcie_mhi`) and a vendor netifd protocol (`qcm`) that upstream does not carry, so an upstream
image has no cellular stack. See `docs/default-config-spec.md` §3.1a-3.

## Which base

**GL 4.8.5** (2026-11-25), from GL's own download API — not the Katalyst partner rebuild.

```
https://firmware-api.gl-inet.com/cloud-api/model/info?model=xe3000
```

Verified: GL's image and the Katalyst rebuild both report device-tree
`compatible = "glinet,xe3000-emmc", "mediatek,mt7981"`. Katalyst's is a rebrand of GL's, eight
minor versions older.

| | Value |
|---|---|
| Vendor image | `xe3000-4.8.5_release1-906-1124-1795497320.bin` |
| Vendor sha256 | `47322ad7050f4935d275b8e2d16db93559fe40e3ef3061cb6dcf234e967e4b3d` |
| Our image sha256 | `22a34f72e63236e8aeb038a092687952d4b44290ebddc6523e0e68c328b8a076` (test build, boot-verified) |

**Keep the vendor `.bin` for whatever release an image was made from.** It is the recovery path.

## The loop

```sh
# 1. unpack
tar -xf vendor.bin                                   # -> sysupgrade-glinet_gl-xe3000/{CONTROL,kernel,root}
unsquashfs -d rootfs sysupgrade-glinet_gl-xe3000/root

# 2. inject (see "What goes in" below)
mkdir -p rootfs/etc/netinv
cp 99-netinv rootfs/etc/uci-defaults/99-netinv && chmod 755 rootfs/etc/uci-defaults/99-netinv

# 3. repack — the flags matter, they must match the vendor's
mksquashfs rootfs newroot -comp xz -b 262144 -noappend

# 4. rebuild the tar with the vendor's member names and no extra metadata
mkdir -p build/sysupgrade-glinet_gl-xe3000
cp sysupgrade-glinet_gl-xe3000/{CONTROL,kernel} build/sysupgrade-glinet_gl-xe3000/
cp newroot build/sysupgrade-glinet_gl-xe3000/root
cd build && tar --format=gnu --owner=0 --group=0 -cf ../our-image.bin sysupgrade-glinet_gl-xe3000

# 5. verify before it goes anywhere near a router
unsquashfs -l <(tar -xOf our-image.bin sysupgrade-glinet_gl-xe3000/root) | grep 99-netinv
```

Proven timings: unpack 0.3 s, repack ~8 s, image 62.1 MB → 62.4 MB. File lists differ by exactly
the one file added (5,040 → 5,041 entries).

## What goes in

`/etc/uci-defaults/99-netinv` — the stage-1 bootstrap. It lands in the ROM squashfs, so a factory
reset makes it reappear and re-run. It must **exit 0** to be consumed; non-zero keeps it for the
next boot (useful: a "no network yet" case retries rather than being lost).

It carries **no per-device credentials**, but it does carry two fleet-wide values:

- the **provisioning token** (shared by every unit). Treat a built image as a secret: mode 600, never in
  git, never on tmpfs. What limits the damage if it leaks is the server-side guard below.
- the **management server's SSH public key**, installed into `/etc/dropbear/authorized_keys`. Public,
  so not a secret; it is what lets the server in when no password works.

Generate it from the live settings rather than by hand:

```sh
DB_PATH=/mnt/HC_Volume_106003546/data.db node tools/gen-bootstrap.mjs /opt/netinv/build/99-netinv
```

## Flash, and the two ways it silently does nothing

```sh
# on the device, detached so the flash survives the SSH session closing
start-stop-daemon -S -b -x /sbin/sysupgrade -- -v /tmp/our-image.bin
```

- **`nohup` does not exist** on this busybox. Neither does `setsid`. `start-stop-daemon -b` works.
- A flash launched with a plain `&` can die with the SSH session — the device never drops, nothing
  is written, and the log says nothing. **Confirm the device actually reboots (~200 s here)**; if
  uptime keeps climbing, the flash never started.

**Keep the configuration.** sysupgrade does by default, and it matters: the ZeroTier/management
identity lives in `/etc/config/zerotier`, in the overlay. Flashing without it returns a unit with
no remote path.

## Safety gate on the device

This firmware family does **not** enforce image signatures, which is why surgery is possible:

- `/lib/upgrade/fwtool.sh` has a signature path, gated on `REQUIRE_IMAGE_SIGNATURE`.
- `/usr/bin/ucert` is **absent**, so the check cannot fail.
- `platform_check_image` for `*emmc*` boards only checks for `ustar` at offset 257.
- `Image metadata not present` is emitted and harmless.

**Always run `sysupgrade -T` first.** It validates and exits before writing.

## The bootstrap is an installer, not a fetcher

Measured on the lab unit: `/etc/uci-defaults` runs from `init.d/boot`, **before the modem has a
bearer**. Putting the fetch there meant waiting for a route that did not exist yet; the script
timed out, exited non-zero, and was never consumed.

So the ROM script now installs a procd service and exits 0. procd starts it after network, which
is when the fetch can work. The service writes `/etc/netinv/done` on success, so it does nothing on
later boots.

**Reset survival is unchanged**: the service lives in the overlay and is deleted by a reset, but
the installer lives in ROM, so it reappears and re-installs the service on the next boot.

**Two things that bit, both caught by running it rather than reading it:**

1. `local n 0` is not a declaration — it parses as `local n` then the command `0`, and busybox
   sh fails with "bad variable name". Use a plain variable; this shell rejects `local` inside a
   sourced function anyway.
2. The installer runs early in boot, but `rcS` may already have enumerated `/etc/rc.d` by then —
   the service was enabled and correct yet never started. The installer now calls
   `$SERVICE start` itself.
3. `procd_set_param respawn` restarts the service **instance** on exit, which bypasses the
   done-check in `start_service`. With it set, the unit re-applied its entire configuration every
   minute, forever — 12 applies in 6 minutes, still going when we looked. Removed; the script is
   its own retry mechanism and a fresh boot retries anyway. Note the guard also lives in the script
   itself, because an init restart would otherwise skip `start_service` too.

## Verified 2026-12-05

Flashed the lab unit (KAT-K500A, `glinet,xe3000-emmc`) from 4.7.17 to our 4.8.5 build:

- Firmware: `4.8.5` · boot clean
- Bootstrap present at `/rom/etc/uci-defaults/99-netinv`, **ran** at first boot, then was consumed
- Keep-config preserved ZeroTier — the unit came back on its management address
- 5G modem up on a carrier address, default route via `rmnet_mhi0`, internet working
- LAN `192.168.8.1/24` intact
- The device dropped ~8 s after launch and returned in 70–200 s
- **Self-provisioned unattended at first boot**: bootstrap installed the service, the service
  fetched 6,047 bytes, applied it, verified it, acked, and wrote its done marker

## Factory reset: proven 2026-12-05

The reset was done on the lab unit, and the bootstrap rebuilt the router unattended. But it only
worked **after** a human set the modem APN, and that gap is the important part:

A reset wipes `/etc/config` entirely — including the modem APN — and the vendor's own defaults do
NOT restore it (its `apnprofile` presets are there, but nothing points the modem interface at one).
That deadlocks the design: the configuration that would fix the WAN is the configuration you can
only fetch *with* a working WAN. The unit sat unreachable for ~7 minutes with no handshake and no
phone-home, which is exactly what that deadlock looks like from the outside.

So the APN list is now baked into ROM and the service rotates through it until one yields a
default route. With that in place the same reset completed with no human involvement at all.

**The lesson, stated plainly:** "the bootstrap restores the router" was only true once the
bootstrap also restored the WAN. Reset survival has to include the path to the platform, not just
the configuration the platform sends.

## Built artifacts

Images are **not** in git. They embed the provisioning token, and this repo is public — so the
binary is the one thing here that must not be committed. It also cannot live in `/tmp` on the
server, which is tmpfs and loses its contents on reboot.

| Image | sha256 | Notes |
|---|---|---|
| `netinv-final.bin` | `39c07b498baf4b7347c141a734860256b61456077f59c2752e32c6ccbc520a0d` | **current** — APN rotation, installer, no respawn |
| `netinv-apn.bin` | `4d8c6b691db97d50f11b070d8a81a18655d2665bf0970895f79ea28f29a4ec9f` | superseded — had the respawn loop |

Stored on the management server at `/mnt/netinv-data/firmware/` (mode 700, not tmpfs).

Any image can be rebuilt from this repo plus the vendor base: verify the base against
`47322ad7050f4935d275b8e2d16db93559fe40e3ef3061cb6dcf234e967e4b3d`, render the bootstrap with
`bootstrapScript()` from `lib/defaultconfig/bootstrap.js`, unsquashfs, inject to
`/etc/uci-defaults/99-netinv`, mksquashfs, tar. The flash procedure is the same
`sysupgrade -T` → `sysupgrade -v` in the section above.

## Rules every bootstrap and stage-2 change must keep

Each of these was broken at least once, and each one cost a dark unit. A fix that breaks one is a
regression however good its reason. `test/openwrt-bootstrap-behaviour.mjs` runs the real script under
busybox against most of them.

1. **Never touch the WAN** in stage 2 (`network.modem_*`, `network.wan`, the qcm proto). Enforced by
   `checkOpenWrtScript`.
2. **Never disable `kmwan`.** It supervises the cellular uplink. Enforced by `build-image.sh`.
3. **Never exit on a transient failure.** No WAN, fetch failed, platform refused, stage 2 rolled back:
   back off (cap 5 min) and try again. "Retries next boot" is not a retry at a customer's house.
4. **Give the configured APN time before rotating** (120 s). On v8 the right APN was dropped at 25 s
   while the modem was still registering.
5. **Done means done and healthy.** The done marker is written only when stage 2 exits 0, and a done
   unit whose tunnel is gone re-provisions.
6. **A finished script must not respawn.** procd `respawn 3600 5 5` restarts a short-lived run up to 5
   times, then stops until next boot (procd `instance_respawn_schedule`). It does not resume after an
   hour. The script stops its own service on success.
7. **Do not roll back over a slow WAN.** Stage 2 waits 3 minutes for the default route. A rollback
   removes the management tunnel, which is worse than a slow modem.
8. **Tokens go in POST bodies**, never URLs. URLs are written to the web server's access log.
9. **Create `/etc/netinv` before writing into it.** It used to work only because the image build made
   the directory.

## The configuration endpoint is guarded

Stage 2 holds the unit's WireGuard private key and passwords, and the token that fetches it is shared
by the whole fleet. So `/provision/config/:serial` (`lib/provisionguard.js`):

- refuses a unit whose management tunnel is **live** (it is already managed, so a request then is a
  test or someone else holding the token). A reset unit has no tunnel, so it is never blocked. To
  re-provision a live unit on purpose: device page, **Allow one re-provision**.
- allows at most 6 serves per serial per hour;
- audits and emails every serve and refusal with the source address. An email you did not expect means
  the token is out: regenerate it and rebuild the image.

## Build inputs are checked

`scripts/build-image.sh` refuses a base image whose sha256 does not match `BASE_SHA256` or
`<base>.sha256`, and writes `netinv-<tag>.manifest` with the image, base and bootstrap hashes and the
`mksquashfs` version. Two people repacking the same base with different tools get different bytes; the
manifest explains why.

Vendor base for 4.8.5: `47322ad7050f4935d275b8e2d16db93559fe40e3ef3061cb6dcf234e967e4b3d`.
