# Spec: replaced factory defaults (RouterOS and OpenWrt)

**Status:** D1, D1a and D2 decided (2026-12-05); D2a/D3 open in §7 · **Date:** 2026-12-05
**Research:** `docs/default-config-research.md` — read that first; this document assumes it.

The goal: a router that has been through our bench comes back **configured for us** when a
customer holds the reset button. This spec defines what goes into that configuration, where it
is generated, how it is delivered, how it is versioned, and how a mistake is undone — for each
platform.

---

## 1. Design in one page

Two stages, on both platforms, because the two things we need have opposite lifetimes:

| | Stage 1 — **bootstrap** | Stage 2 — **configuration** |
|---|---|---|
| What it is | ~40 lines: WAN up, identify by serial, ask the platform | The real config: LAN, DHCP, WiFi, users, firewall, services, overlay |
| Contains secrets | **No.** A token, and nothing else | Yes |
| Changes how often | Rarely (a platform contract change) | Often |
| Where it lives | ROM: RouterOS `custom-script` / OpenWrt baked `uci-defaults` | Server-side, generated on request |
| Delivered by | Netinstall `-s` / Image Builder `files/` | The router fetching it on first boot |
| If it is wrong | Re-`netinstall` / re-flash (bench) | Fix the record, reboot the router |

Stage 1 exists so that stage 2 can be wrong. That is the whole point: the bootstrap is small
enough to be obviously correct and dumb enough that it never needs to change, and everything
that will change is far away from the firmware.

### 1.1 Invariants

These are non-negotiable and must be enforced by tests, not by review.

1. **Management survives.** After a reset the router is reachable by at least two independent
   paths: the overlay/first-boot fetch (WAN), and physical LAN-side recovery (RouterOS MAC
   access via a populated `LAN` list; OpenWrt failsafe / U-Boot web recovery).
2. **Never wipe the recovery path.** No default config may set `protected-routerboot` or
   `boot-device=nand-only`, or disable failsafe, unless it is a separate, explicitly recorded
   decision for that device.
3. **Idempotent.** Applying stage 2 twice changes nothing the second time. Stage 1 is
   ROM-resident and never "applied" twice by us.
4. **Archived devices are never contacted.** Every reach-out path (phone-home, push, retry)
   carries `archived_at IS NULL`, same as the rest of the platform.
5. **No secrets in the stage-1 artifact**, and no credentials in git, logs, test fixtures, or
   the audit trail.
6. **One source of intent.** Stage 2 is derived from the same declarative template rows that
   drift detection reads, so shipped config and checked config cannot diverge.

---

## 2. RouterOS / MikroTik

### 2.0 Management overlay: WireGuard, and it is not a close call

Decision (2026-12-05, owner's question): **WireGuard is the default in the default config.
ZeroTier remains supported for existing devices but is not what a fresh reset comes back to.**

Five reasons, in order of how much they would hurt us:

1. **The key is ours; the ZeroTier identity is not.** A WireGuard private key is a string in our
database — the same router, reset a hundred times, gets the same identity and is reachable
immediately. ZeroTier generates its identity **on the device** (`identity.secret`) and its
membership is *authorised at ZeroTier Central* against that generated node ID. Lose the identity
and the router comes back as a **stranger** that has to be approved by a human in a web console
before anything can reach it. That is the exact failure mode this whole project exists to
remove.
2. **`/var` is RAM on OpenWrt — measured on our own lab unit — so a ZeroTier node ID *can* be
   lost on a reboot, and is lost on a reset.** Verified twice: `base-files` ships `/var` as a
   symlink to `tmp`, and the KAT-K500A's `/var` really is `-> tmp`. The OpenWrt zerotier service
   defaults its `CONFIG_PATH` to `/var/lib/zerotier-one`, which is in RAM, and it has a
   `config_path` option for persisting the identity *precisely because of this*.

   **Correction, measured 2026-12-05:** on that unit the identity is *not* lost on reboot, because
   the vendor persists the node secret in UCI (`zerotier.gl.secret`) and `zerotier-one` writes
   `identity.secret` on first run. The node kept `054bf129cf` across a reboot. My earlier wording
   — "a new node ID after every power cycle" — was too strong for vendor firmware.

   What survives is still not good enough: the secret lives in `/etc/config/zerotier`, in the
   **overlay**, which a factory reset deletes. So a reset still costs the ZeroTier identity and
   needs manual re-authorisation at Central — which is the case this project exists to remove.
   The argument for WireGuard stands; the reason narrows from *any reboot* to *any reset*.
3. **WireGuard is in the base system; ZeroTier is an extra package.** On RouterOS, WireGuard is
   part of the `routeros` package we already netinstall; ZeroTier is a separate `.npk` we would
   also have to fetch and keep versioned. On OpenWrt, the ZeroTier package installed at runtime
   lands in the overlay — **the thing a reset deletes**. WireGuard's kernel module has the same
   constraint, which is one more reason the image has to be ours (§3.1).
4. **Fewer dependencies between a reset and a reachable router.** WireGuard needs the kernel and
   our own endpoint; that is all. ZeroTier needs the package, `kmod-tun`, a running planet/moon
   root, and a controller that knows the node. Every one of those is somewhere a reset can
   interrupt.
5. **We already have the hub.** `wg_*` settings are populated (`wg_server_pub`, `wg_subnet`,
   `wg_supernet`, `wg_server_priv`) and the endpoint is a hostname, so the address can change
   without touching a single router. ZeroTier's advantage — NAT traversal from both ends — buys
   us nothing when the hub is the side with a public address.

**What ZeroTier is actually better at, honestly:** L2 adjacency, and reaching a router whose WAN
is behind CGNAT *without* the router dialling out. The second matters only if a device cannot
make an outbound UDP connection at all — and our managed units all can, because the router is the
client in both designs. For cellular units, outbound UDP from the router works through carrier
NAT in the same way regardless of which overlay it is, so neither wins there.

**Migration, not a cut-over.** Two devices are currently on ZeroTier and four on WireGuard (one
unset). Nothing here removes ZeroTier support: the driver, the Central integration and the
`zt_node_id` field all stay. The change is that a *new* default config brings up WireGuard, so
the fleet converges as units are reset or re-provisioned, and no device is cut off today.

**The risk in this design, stated once.** A WireGuard overlay is the management path, so a
bad WireGuard block in the default config removes the very path we would use to fix it. The
mitigations, all of which are mandatory: the `LAN` interface list is populated (MAC access on a
LAN port — §2.6 of the research), the firewall opens `wg-mgmt` explicitly, and the stage-2 apply
proves reachability with an ack before it deletes its retry (§2.6 of this spec). Note the current
router-default generator gates the whole WireGuard block on `mgmt_overlay === 'WireGuard'` and
emits **nothing at all** for a device on ZeroTier or with no overlay set — so a reset unit can
come back with no management path whatsoever. That is the bug this section exists to kill.

### 2.1 Delivery — netinstall package on a MikroTik

Decided 2026-12-05: the netinstall server is a **RouterOS device** running the `netinstall`
package, not a Linux bench. One entry per bench segment:

```
/tool/netinstall/add interface=bench1 ip-range=<range> \
    script-file=bootstrap.rsc mode-file=harden.rsc \
    keep-old-configuration=no apply-default-configuration=yes \
    install-once=yes version=<pinned> extra-packages=<wifi driver>,<…>
```

- `script-file=bootstrap.rsc` → installs it as `/system/default-configuration/custom-script`.
  Re-runs on every reset, survives RouterOS upgrades, replaced only by another Netinstall.
- `mode-file=harden.rsc` → runs **once**, first boot, before the config script, then deletes
  itself. This is where the irreversible, bench-only decisions go.
- `apply-default-configuration=yes` so the unit comes up properly on the bench.
- **`keep-old-configuration=no` is mandatory.** The package default is *yes*, which preserves
  whatever broken config the unit arrived with. This one field is the difference between
  "provisioned" and "believed provisioned".
- `install-once=yes` plus, for a single unit, `mac-address=` — the entry otherwise answers any
  BOOTP request on that interface, and a neighbouring router is a real way to wipe the wrong
  device.
- `version=` pinned per architecture: without it the package installs the *latest* build of the
  update channel, so an unpinned bench silently drifts our standard build.

Two-step mode for anything not fully trusted: `wait=yes` parks devices in Etherboot; release
with `/tool/netinstall/devices/install numbers=N` after reading MAC/model/arch off
`/tool/netinstall/devices/print`.

`provision-node/` (the Pi + `netinstall-cli`) is **not deleted**, but it stops being the
production path: it remains the fallback for a bench with no spare MikroTik, and because
`netinstall-cli` serves local `.npk` files it still works when the uplink is down. The fields
map 1:1 (`script-file`↔`-s`, `mode-file`↔`-sm`, `apply-default-configuration`↔`-r`).

**Preflight the bench router before it is trusted with a fleet:** package installed, working
DNS, `cache-directory` on storage (not RAM) big enough for every architecture we install, and
the cache pre-seeded for the pinned version so a run does not depend on a live download.

### 2.2 Stage 1 — `bootstrap.rsc`

Contents, in this order, and nothing else:

1. **Identity & services, minimum viable.** Identity = serial-derived placeholder; `admin`
   password set to the bench-recorded value *only if* it is supplied at generation time
   (see §2.5); `/ip service` limited to what we need (`winbox` on LAN list, `ssh` on LAN list,
   `www`/`api` off unless the device record says otherwise).
2. **`LAN` interface list populated** from the model's port map (`ether2..N` + bridge), plus
   `WAN` for `ether1`. This is both security scope and rescue path (§2.6 of the research).
3. **WAN + LAN + NAT**, following MikroTik's own defconf shape — `in-interface-list=!LAN`
   rather than naming interfaces, and `connection-state=established,related,untracked` in every
   input/forward accept.
4. **WiFi omitted entirely.** Stage 1 is WiFi-free on purpose: it is the one thing whose menu
   name varies by package, and it is the one thing that can be set safely later.
5. **Phone-home scheduler** — `start-time=startup interval=0s`, per MikroTik's documented
   pattern: wait for interfaces, wait for a default route (bounded), then
   `fetch` the device's config from the platform by serial, write it to a file, and hand it to
   an applier that is *safe to fail*.

Whole thing wrapped in `:if ($action = "apply") { … }` — matching stock defconf — because
RouterOS runs the script's `:if ($action = "revert")` branch when the default configuration is
removed. Keeping both branches means our default can be taken off a device cleanly, which is
how we get back to a stock unit if we ever have to hand hardware away (exact removal command to
be confirmed on the bench, not assumed).

**Explicitly not in stage 1:** firewall blocklist entries, users beyond admin, DHCP reservations,
qdiscs, WireGuard, WiFi, packages. All stage 2.

### 2.3 Stage 1 — `harden.rsc` (the `mode-file`, runs once)

- `device-mode` baseline (and record it — it is awkward to change later, and on ≥7.17 gates
  `/system/routerboard settings`).
- `reformat-hold-button` / `-max` narrow window, so the "wipe everything" hold cannot happen by
  accident in a customer's hands.
- `preboot-etherboot=<n>s` + `preboot-etherboot-server=<recovery router IP>`: a bootloader-level
  Netinstall window that survives a RouterOS downgrade, pointed at a MikroTik that already runs
  the netinstall package (§2.1). This is our best recovery asset — and it is **only** a real
  recovery path where we control a second RouterOS device in the same Layer 2 (POPs, multi-router
  sites). For a lone router at a customer site it is a Netinstall window with nobody listening.
- `auto-upgrade=no` (upgrades are a platform decision, not a bootloader accident).
- Written to be **idempotent and auditable**: each line either sets an absolute value or checks
  first, and the script logs what it changed before deleting itself.

Deliberately **not** in the mode script by default: `protected-routerboot=enabled`. It disables
Netinstall — it removes the recovery path we just built. Available as an opt-in per customer.

### 2.4 Stage 2 — the configuration

Served by `GET /provision/:serial` (existing, token-gated, session-less), but **the payload
changes format**: instead of a `.rsc` export to `/import`, it is a **generated apply script**.

Why not `/import` of an export: an export omits users and passwords (research §4.1), so the
"restore" silently leaves the router without credentials, and the script has already deleted
its own scheduler by then. A generated apply script can set users explicitly, is idempotent by
construction, and is versioned with the platform.

Generation lives in `lib/defaultconfig/` (new), not in `domains/network.js`:

```
lib/defaultconfig/
  index.js        orchestration: device + model + templates → { script, platform, version }
  routeros.js     the RouterOS emitter (stage-2 body + stage-1 bootstrap)
  openwrt.js      the OpenWrt emitter (uci-defaults + stage-2 apply)
  ports.js        per-model port map: which ether is WAN, which are LAN, radios, arch
  safety.js       the invariant checks in §1.1, run on every generated output
```

`ports.js` is the part that cannot be guessed: hAP ac lite, RB3011, ax2/ax3 and the GL units
differ in port count, radio count, and wireless package. It is a data table keyed by model,
seeded from the device record and verifiable against `/system/routerboard/print` +
`/interface/print` on the bench.

**WiFi in stage 2** is written as a *detecting* block, because stage 2 runs on a live router
that can be asked what it has:

```
:if ([:len [/interface/wifi find]] > 0) do={ …wifi stack… }
:if ([:len [/interface/wireless find]] > 0) do={ …wireless stack… }
```

Guard every stack-specific block this way, and keep each block self-contained so a failure
inside one cannot stop the rest — verified on the bench (research §7.3), because the
`:do … on-error={}` guarantee is not documented.

### 2.5 Secrets

- Stage 1 carries **no** device password, WiFi PSK or WireGuard key. It carries a provisioning
  token (rotatable, revocable, useless without the platform) and a serial number.
- Stage 2 is fetched over HTTPS by the router and applied, then **deleted from the device**
  (`/file remove`) so it does not sit on flash.
- `custom-script` is world-readable to any RouterOS user, which is why it holds nothing.
- WiFi PSKs and keys stay in the database and in the `device_templates` intent, never in git,
  never in a generated artifact that is committed or attached to a report.

### 2.6 Apply-and-rollback on RouterOS

RouterOS has no `uci apply` with a timer. The safe pattern for stage 2, which we adopt:

1. Apply into a **guarded order**: identity/users first, then the things that cannot cut us off,
   then LAN/DHCP, then firewall **last** — and within firewall, an explicit
   "accept established,related,untracked" and "accept from LAN list" ahead of anything else.
2. Immediately after the firewall block, the router **proves** it is still reachable: it fetches
   a tiny `GET /provision/ack/:serial` from the platform. If that fails, it restores the
   pre-change state (see 3).
3. Because users are set before the firewall, and the phone-home scheduler is created by
   stage 1 and only removed after a successful ack, a failed apply is retryable on next boot
   rather than fatal.

Safe mode is used for anything we push interactively (already the house pattern for RouterOS
work), but cannot be used for an unattended first-boot script — hence the ack check.

### 2.7 Versioning

Every generated artifact carries a header:

```
# netinv default-config · platform=routeros · schema=2 · model=<model> · serial=<serial>
# generated by platform <git-sha> at <iso8601> · bootstrap=1.4 · stage2=2.1
```

`schema` is the contract between the bootstrap and the platform. The bootstrap sends its
`schema` and platform version with the fetch; the platform refuses to serve a stage 2 the
bootstrap cannot understand, and instead serves the **last-known-good** for that bootstrap
version. This is what makes it safe to ship a new stage 2 without re-netinstalling the fleet.

---

## 3. OpenWrt / GL.iNet

### 3.1 Delivery — DECIDED 2026-12-05

**You cannot "modify what is there" and have it survive a reset.** The overlay is the only
writable place, and a factory reset deletes it — that is the finding this whole document rests
on (§3.1–3.2 of the research). So "modify the existing firmware safely" is available for the
*steady state* only; it cannot deliver the reset guarantee.

**Building a GL.iNet image that keeps their UI is also closed to us.** GL's public imagebuilder
last moved in **January 2023**, its configs stop at the 3.x era, and GL's own spokesperson
confirmed they **pulled the builder** ("We removed that builder from github") and that the UI/API
was never open source; the builder's README says commercial use needs a **commercial licence**.
The repository that held the 4.x builder (`gl-infra-builder`) is now a 404. So the "just re-bake
their firmware with our file added" option does not exist without a licence negotiation.

**What does exist: upstream OpenWrt supports this hardware natively.** `target/linux/mediatek`
carries first-class device definitions:

```
define Device/glinet_gl-xe3000
  DEVICE_MODEL := GL-XE3000
  DEVICE_DTS := mt7981a-glinet-gl-xe3000
  SUPPORTED_DEVICES := glinet,gl-xe3000
```
— `target/linux/mediatek/image/filogic.mk` (OpenWrt `main`)

The same file defines `glinet_gl-x3000` (the sibling model) and the shared package set includes
`kmod-usb-net-qmi-wwan`, `kmod-usb-serial-option` and `uqmi` — i.e. **the 5G modem is supported
through standard QMI**, not through GL's proprietary daemon. So option (a) is real: build our own
image for `glinet_gl-xe3000` and bake the bootstrap in.

**Decision: (a), with the cost stated plainly.** We build our own image. Nothing else survives a
reset on this hardware. What we give up:

- GL's web UI, GoodCloud and their modem app. We do not use the UI for management (we drive
  ubus/UCI directly), but the local recovery story changes from "customer opens 192.168.8.1 and
  sees a familiar page" to "customer sees a bare OpenWrt LuCI, if we ship it", so ship LuCI.
- GL's Wi-Fi/modem tuning. Upstream carries the mt7981 driver and firmware package; this is a
  regression *risk*, not a known regression — it needs a real unit.
- GL's own update channel. Firmware becomes ours to build and maintain.

Two hard preconditions before this is used on a customer unit: **1)** prove the U-Boot recovery
path works on a real XE3000 (upstream images are not GL-signed; whether GL's U-Boot web recovery
will accept one is `unverified` and is the one thing that could turn a bad build into a
return-to-vendor unit); **2)** confirm the modem registers and passes traffic under upstream
OpenWrt on our carrier, on the bench, not in theory.

### 3.1a The KAT-K500A — answered on real hardware 2026-12-05

Measured on the lab unit (`Spark`, device 74), not inferred:

| Question | Answer |
|---|---|
| Board identity | `board_name` = **`glinet,xe3000-emmc`**, model `KAT-K500A` |
| Device tree | `compatible` = `glinet,xe3000-emmc,mediatek,mt7981` |
| Vendor firmware | `glversion` **4.7.17**, OpenWrt 21.02-SNAPSHOT, target `mediatek/mt7981` |
| ROM uci-defaults | **69 scripts** (`00-gl-hw-env`, `01_gl_system`, `02_gl_wifi`, `03_gl_switch`, …) |
| Reset handler | vendor `/etc/rc.button/reset` present (not stock OpenWrt's) |
| `/var` | **symlink to `tmp`** — RAM, confirmed |
| Provisioning flag | `glconfig.general.inited = 1` |

**So it is a genuine GL.iNet XE3000 build, rebranded.** Katalyst did not fork the platform; the
reset hook, the firmware stack and the board identity are GL's. That settles the KAT question in
the useful direction: the device is not a bespoke platform we would have to reverse-engineer.

**But it does not follow that we can flash it today.** `board_name` is `glinet,xe3000-emmc` and
upstream defines only `SUPPORTED_DEVICES := glinet,gl-xe3000` (plain XE3000, DTS
`mt7981a-glinet-gl-xe3000.dts`, `compatible = "glinet,gl-xe3000"`). Upstream carries
**no `-emmc` variant for this board**, and `sysupgrade`'s compatibility check compares
`/tmp/sysinfo/board_name` against the image's supported list literally. So an upstream image
would be refused by the device's own check before a byte was written — which is the safe
outcome, not a disaster, but it means **an upstream image is not flashable on this unit as it
stands**.

### 3.1a-1 The vendor firmware, taken apart (2026-12-05)

We have the Katalyst `.bin` (4.7.17, 62 MB). It is not opaque — it is a plain OpenWrt
`sysupgrade` tar, and everything worth knowing is readable without running it.

```
sysupgrade-glinet_gl-xe3000/CONTROL   BOARD=glinet_gl-xe3000
sysupgrade-glinet_gl-xe3000/kernel    FIT image (DTB + ARM64 kernel)
sysupgrade-glinet_gl-xe3000/root      SquashFS 4.0, xz
```

The kernel FIT embeds a second device tree, and that is where the answer is:

| | Vendor 4.7.17 | Upstream OpenWrt main |
|---|---|---|
| `compatible` | **`glinet,xe3000-emmc`**, mediatek,mt7981 | `glinet,gl-xe3000` |
| `model` | GL.iNet GL-XE3000 | GL.iNet GL-XE3000 |
| Storage | **eMMC** (`preloader := mt7981-bl2 emmc-ddr4`) | **eMMC** (`mt7981-bl2 emmc-ddr4`) |
| Rootfs | `root=PARTLABEL=rootfs rootwait` | `root=PARTLABEL=rootfs rootwait` |
| Console | ttyS0 115200 | ttyS0 115200 |

**The hardware is the same build class.** Upstream's XE3000 target is already an eMMC
(preloader `emmc-ddr4`, eMMC block partitions in the DTSI) — not a NAND device we would be
porting to. Rootfs selection is by partition label on both sides, so the storage layout agrees.

**The entire difference is the compatible string.** The vendor calls this board
`glinet,xe3000-emmc`; upstream calls the same board `glinet,gl-xe3000`. That is why
`sysupgrade` refuses an upstream image: it compares `/tmp/sysinfo/board_name` against the image's
`SUPPORTED_DEVICES` literally, and `glinet,xe3000-emmc` is not in the list.

So "make our own image" is smaller than it looked: **add the alias**, do not fork the board.

```
define Device/glinet_gl-xe3000
  ...
  SUPPORTED_DEVICES := glinet,gl-xe3000 glinet,xe3000-emmc
```

Two things to be honest about before that is trusted:

1. **The vendor DTB carries a `gl-hw-info` block upstream does not** — `device_mac`,
   `device_sn`, `device_sn_bak`, `country_code`, `device_cert`, read from `/dev/mmcblk0p3` at
   fixed offsets, plus `cfg-partition = /dev/mmcblk0p5`. That is where the board serial and
   factory MAC live on these units, and it is how the vendor's own dmesg/board name is derived.
   Losing it is not fatal (upstream reads MACs from the `factory` partition instead) but it means
   **serial-based provisioning would stop identifying this unit**, which is the mechanism the
   whole default-config design depends on. That has to be checked on hardware before an upstream
   image is used in the field: `cat /tmp/sysinfo/board_name` and
   `/system routerboard get serial-number`-equivalent after flashing.
2. **The U-Boot recovery question is still open.** Our image would not be vendor-signed, and I
   have not confirmed that GL's U-Boot web recovery accepts an unsigned upstream image. If it
   does not, a bad build on a field unit is a return-to-vendor job. This is the one risk that
   argues for proving the whole path on the lab unit, with the vendor `.bin` on hand to flash
   back through the same recovery page.

Preference order, updated:
0. **Carry the `SUPPORTED_DEVICES` alias** and, if feasible, a small `gl-hw-info` shim so the
   serial survives. Cheapest correct option; a patch of a few lines, not a fork.
1. ~~Contribute an `-emmc` device definition~~ — now known to be the same thing as (0): the
   board is not a separate variant, only mis-named.
2. Confirm the plain image on hardware before ever using `--force`.
3. Keep the vendor image and give up reset-survival on this model.

Nothing here blocks the MikroTik work, and no OpenWrt unit is in the field yet.

### 3.1a-2 Which image is easiest to modify — tested, not guessed (2026-12-05)

Three candidate sources, and they are not close.

| | Source available? | Build effort | Proven? |
|---|---|---|---|
| **Modify the vendor image** (add our file, repack) | Not needed | ~10 seconds of work | **Yes — validated on the unit** |
| GL's own source (`gl-image` SDK) | Yes, 1.5 GB repo | Hours; containerised build | N/A — does not cover this model |
| Upstream OpenWrt + alias | Yes | Hours; full build tree | Partly |
| Katalyst source | **Does not exist** | — | — |

**Vendor image surgery works, and I proved it end to end.** The sequence, all measured:

```
unsquashfs vendor/root          -> 7188 entries, 0.3 s
add etc/uci-defaults/99-netinv  -> one file
mksquashfs -comp xz -b 262144   -> 7.8 s, 59.1 MB -> 59.4 MB
tar -cf image.bin sysupgrade-*/ -> structure identical to the vendor's
sysupgrade -T image.bin         -> ACCEPTED (rc=0) on the live unit
```

The rebuild is faithful: 7188 files in, 7189 out, and the only difference between the two file
lists is our own file. Permissions and timestamps carry through.

**Why the device accepts it** — this was the decisive check, not an assumption:
`/lib/upgrade/fwtool.sh` has a signature path, but it is gated on `REQUIRE_IMAGE_SIGNATURE`, and
**`/usr/bin/ucert` is absent on this unit**, so the check cannot fail. `platform_check_image` for
`*emmc*` boards validates only that the file begins with `ustar` at offset 257. The message
`Image metadata not present` appears and is harmless.

**This delivers exactly what we needed:** the file lands in the ROM squashfs, so
`/etc/uci-defaults/99-netinv` re-runs after a factory reset. Same mechanism as an OpenWrt image
built ourselves, without building one.

**Why the alternatives lose:**

- **GL's `gl-image` SDK** is real and current (pushed Oct 2026) but ships configs for **one model**
  (`gl-mt3600be`) at 4.8.7 and 4.9.0. There is no XE3000 config. Worse, its three configs are
  explicit: `open-source` (GL proprietary modules **excluded**), `baseline` (the shipping build
  with proprietary modules — described as "internal"), and `ccs-validation`. The one that would
  reproduce our firmware is the internal one. Not a path we can take.
- **Katalyst publishes no source at all** — the two `katalyst*` GitHub accounts are unrelated
  companies. Their firmware is `.bin` only, which is exactly why surgery is the route.
- **Upstream OpenWrt** is legitimate and reproducible, but it is a build tree, not an afternoon,
  and it drops GL's UI **and `gl_modem`** — which our own GPS polling calls
  (`lib/openwrt-gps.js`). We would be trading a proven 10-second process for a multi-hour one
  that loses a feature we use.

**Honest costs of surgery, which do not go away:**

1. **Per-release work.** Every vendor update means repeating the unpack/inject/repack by hand.
   That is scriptable (`tools/` has a natural home) but it is ours to maintain, and a vendor
   release that changes partition layout breaks it silently.
2. **We inherit their security posture.** No upstream CVE fixes, no kernel updates, no audit
   trail. Their build, their bugs, forever.
3. **We would be redistributing modified vendor firmware.** For our own devices in our own fleet
   this is ordinary and defensible; shipping it to customers as *our* firmware is a licensing
   question I am not qualified to settle, and I would want that answered before it leaves the lab.
4. **Not reproducible.** Two people doing surgery on the same `.bin` produce byte-different images
   unless they pin the squashfs tool and its options.

**Recommendation:** surgery as the delivery mechanism *now*, because it is proven and it routes
around a licensing wall; upstream-building later, if the fleet justifies it. Record the exact
vendor version and the squashfs command in the image, so a unit in the field can answer "what am
I actually running".

One thing not yet proven: we have validated the image is *accepted*, not that the device **boots**
it. That is the remaining test and it is a flash — which is why it should be deliberate.

### 3.1a-3 The case for building our own — and the wall it hits (2026-12-05)

The security argument is correct and the numbers are bad. Measured on the lab unit:

| Component | Running | Status |
|---|---|---|
| OpenWrt | **21.02-SNAPSHOT** | EOL **31 May 2023** (a snapshot, not even a point release) |
| Kernel | 5.4.211 | 2020-era LTS branch; built Jun 2026 |
| libopenssl | **1.1.1q** | 1.1.1 went EOL **11 Sep 2023** (last was 1.1.1w) |
| dropbear | 2024.86 | Reasonably current |
| Package count | 485 | Including ~40 `gl-sdk4-*` packages |

Two honest readings. The charitable one: GL is *not* abandoning it — the kernel was compiled in
June 2026 and dropbear is from 2024, so they are cherry-picking fixes. The uncharitable but
accurate one: **the foundation is an EOL snapshot with an EOL TLS library**, and anyone
auditing us will say so. Neither is wrong.

**Branding is also a real argument, and I understated it.** A modified vendor image ships GL's
`gl_home.html`, their UI and their model strings. You *can* swap images and strings inside the
squashfs, but you would be reskinning somebody else's UI — and GL's UI/API were never open
source. Doing branding properly means owning the whole stack.

**So why not build? Because the modem is not upstream.** This is the finding that decides it:

```
network.modem_0001.proto='qcm'
network.modem_0001.device='/dev/mhi_QMI0'
/lib/modules/5.4.211/pcie_mhi.ko     (GL-built, GPL v2, vermagic 5.4.211)
/lib/netifd/proto/qcm.sh             (vendor protocol handler)
```

Upstream OpenWrt has **neither `pcie_mhi` nor a `qcm` netifd protocol** — I searched the tree.
The `uqmi`/`qmi` path upstream is for USB modems attached via `cdc-wdm`; this is a PCIe MHI modem
driven by a vendor kernel module. On a 5G router, the modem *is* the product.

So "build upstream" is not a longer build — it is a **kernel driver porting project**:
`pcie_mhi` from 5.4 to a current kernel, plus a netifd protocol to bring the bearer up. That is
weeks of work with real risk, done by us, on hardware we have one of.

**Where that leaves the decision — a staged path, not a binary:**

1. **Now: vendor image surgery.** Proven, 10 seconds, gives the reset guarantee today. Rebrand
   what we can (hostname, logo, strings) without pretending the code is ours. Accepted risk: EOL
   base, documented and reviewed.
2. **Next, if the fleet grows: firmware from GL's `gl-image` SDK.** It is current and it *keeps*
   the proprietary modem stack — which is the thing we cannot replace. Blocked on getting a
   config for this board (their public configs cover one model only, and the one that would
   reproduce shipping firmware is labelled internal). **This is a conversation with GL, not a
   build.**
3. **Later, if the modem becomes upstreamable: our own image.** Only worth starting if `pcie_mhi`
   appears upstream or we decide the cellular stack is ours to maintain. Plain LuCI or our own
   UI, real branding, real lifecycle.

The ordering is deliberate: (1) delivers the actual requirement today, (2) is the correct
long-term fix and needs a vendor relationship, (3) is a product decision we have not earned yet.

**What I would ask GL for, concretely:** an `-emmc` XE3000 device config for `gl-image`, and
confirmation of the terms for shipping a rebranded build. That single email moves us from (1) to
(2) without any of the kernel work in (3).

### 3.1a-4 Modifying GL's own image is the right base, not Katalyst's

The obvious question — GL's firmware already carries the modem drivers, so why not modify *their*
image — turns out to be the right answer, and a better one than what I did first.

Measured from GL's download API (`firmware-api.gl-inet.com/cloud-api/model/info?model=xe3000`):

| | Katalyst build | GL build |
|---|---|---|
| Version | 4.7.17 | **4.8.5** (25 Nov 2026) |
| `CONTROL` BOARD | `glinet_gl-xe3000` | `glinet_gl-xe3000` |
| DTB compatible | `glinet,xe3000-emmc` | **`glinet,xe3000-emmc`** |
| Kernel | 5.4.211 | 5.4.211 |
| `gl_modem`, `qcm.sh`, `pcie_mhi.ko` | present | **present** |
| uci-defaults entries | 69 | 78 |

Two things follow.

**1. GL's image is the better base.** It is eight minor versions newer, still current, and — this
is the important part — it carries the *identical* board compatible string. The `-emmc` naming
that made upstream refuse the image is GL's own, not something Katalyst introduced. So GL's image
is the upstream of the Katalyst rebrand, and we should be modifying GL's.

**2. The surgery is proven on it, not assumed.** Same loop, same result: unpack 5,040 entries,
inject `etc/uci-defaults/99-netinv`, repack (62.1 MB → 62.4 MB), and the file lists differ by
exactly the one entry added. What I validated on Katalyst's 4.7.17 image applies unchanged to
GL's 4.8.5, and the image we ship should be built from the newer one.

**The security position does not improve.** GL 4.8.5 is still `21.02-SNAPSHOT` with
`libopenssl 1.1.1q`. Newer on top, same EOL foundation. Buying a newer GL release buys features
and bug fixes, not a modern base — which is why the build path in §3.1a-3 still matters, and why
the request in `docs/gl-inet-request.md` asks about the base upgrade explicitly.

**Revised short-term answer:** modify **GL's 4.8.5** image, not the partner build. Keep the
vendor `.bin` it was made from alongside every image we produce, so recovery is always the exact
firmware that matched.

### 3.1b Nothing here is urgent, and that matters

There is currently **no OpenWrt device in inventory** — all seven units are record-typed as
RouterOS. The XE3000/K500A exist in the model catalog but are not deployed. So this is a decision
for the next unit that ships, not a build we should stand up today: an image pipeline has ongoing
cost and nothing to build for yet.

(Caveat: two of those seven are not MikroTik hardware at all and are mis-typed as RouterOS — a
Ubiquiti switch and an Arris modem. That is a separate data-quality issue, noted separately, but
it means "no OpenWrt device" is read off a `platform` column that is not yet reliable.)

### 3.2 Stage 1 — `99-netinv`

- Runs mid-sequence (sorts before `zzzz_gl_init_done`), so it must not assume GL's `glconfig`
  flag is set, and must not set it.
- Must **exit 0** only when it has genuinely finished, because exit 0 deletes the script and
  exit non-zero retries it on every boot forever. Anything that can fail transiently (network,
  fetch) must therefore *not* be in the uci-defaults script itself — it installs an init
  script / procd service and exits 0.
- Installs the real work as a **procd-managed one-shot** that runs after `network` is up, so
  the "no networking yet" problem that plagues `uci-defaults` is avoided, and so the same code
  path works on first boot and on any later boot.
- Touches only `netinv_*` named UCI sections — the existing rule from
  `lib/drivers/openwrt-write.js`, and it matters more here: we are setting defaults on a router
  that may be someone's existing install.

### 3.3 Stage 2 — apply

Reuses the existing, already-hardened path: `stageApply(ops)` (`lib/drivers/openwrt-write.js`)
over `applyConfirmed` (confirmed apply + timer + self-rollback, `lib/drivers/openwrt.js:1068`).
That mechanism is the OpenWrt equivalent of the ack-and-rollback in
§2.6 and is a genuine advantage over RouterOS — **we do not need to invent anything here, and
must not bypass it with bare `uci commit`.**

Op builders come from the same declarative diff (`diffOpenWrt`) that drift detection uses, so
applying intent and detecting drift are literally the same function. This is the main reason to
put per-device intent in `config_templates` rather than in a bespoke default-config blob.

### 3.4 Safety on OpenWrt

- Primary recovery: **failsafe** (preinit shell; `boot` never runs, so bad uci-defaults can be
  removed) — this is the reason stage 1 must stay small and auditable.
- Last resort: **GL U-Boot web recovery** at `192.168.1.1`, which needs no working OpenWrt.
  Documented per-unit, with the risk stated: it wipes settings and plugins.
- Never disable failsafe in an image. Never ship an image we have not booted on real hardware.

---

## 4. What "provisioning" means end to end

1. Bench: netinstall/flash with stage 1 (+ `-sm` on RouterOS).
2. Router boots, comes up with WAN only, phones home by serial.
3. Platform: looks up the device (archived → refuse), generates stage 2 from device record +
   template intent + model port map, serves it.
4. Router applies, acks, deletes the fetched file. Platform records `provision_complete` with the
   artifact version.
5. Later resets repeat 2–4 with no human involved.
6. Drift detection (`configtemplates.diffRouterOS` / `diffOpenWrt`) checks that what is on the
   box still matches the same intent stage 2 was generated from. **One source of intent, two
   consumers.**

---

## 5. Failure modes and their blast radius

| Failure | Blast radius | Recovery |
|---|---|---|
| Stage 1 script has a syntax error | Router comes up as stock MikroTik / stock GL after a reset | Bench: re-netinstall / re-flash. No remote path — this is why stage 1 is tiny and has no logic |
| Stage 2 generation is wrong | One device, wrong config, still reachable | Fix record, reboot device, re-fetch |
| Stage 2 apply cuts management | One device | RouterOS: ack-check triggers restore. OpenWrt: `applyConfirmed` rolls back on its own |
| Platform unreachable at first boot | Router stays on stage-1 config (WAN+LAN only) and retries | Self-heals when platform returns; no site visit |
| WiFi block kills radios | WiFi only, management intact | Fix intent, re-apply |
| Token leaks | Attacker can fetch a config for a known serial | Rotate token (existing endpoint), audit log already records `provision_restore` |

The design intent behind the table: **no single mistake should require a site visit, and the
only mistake that does (stage 1) is small enough to be reviewed line by line.**

---

## 6. Tests, before this touches hardware

1. **Golden-file tests** for `lib/defaultconfig` per model family (hAP ac lite, RB3011, hAP ax2,
   XE3000): generated stage 1 and stage 2 compared against reviewed fixtures.
2. **Invariant tests** (`safety.js`): for every model fixture, assert LAN list is populated,
   assert no `protected-routerboot` / `nand-only` / failsafe-disabling, assert no secret
   patterns (private key, password, PSK) appear in a stage-1 artifact.
3. **Idempotence test**: feed the generated stage 2 through `diffRouterOS` / `diffOpenWrt`
   against a simulated current-state built from the same output — result must be empty.
   *(For the package library this is already covered: `test/routeros-packages.mjs` proves a
   re-run downloads nothing, and that a file whose bytes changed on disk is re-fetched rather
   than trusted.)*
4. **Archived-device test**: `/provision/:serial` for an archived device must 404 and must not
   generate.
5. **Bench-entry lint**: a test that the `/tool/netinstall` entry we generate for the bench sets
   `keep-old-configuration=no`, a pinned `version=`, `install-once=yes`, and both
   `script-file` and `mode-file` — the four fields whose omission silently produces an
   unprovisioned or drifting unit (research §2.8).
6. **RouterOS syntax**: no parser exists; rely on the golden files plus a bench `import` of each
   under `:do … on-error={}` to prove the script is at least accepted.
7. **Regression**: existing `test/` suite must stay green (the generator move must not change
   `/api/devices/:id/default-config` behaviour beyond the documented format change).
---

## 7. Decisions

**D1 — DECIDED 2026-12-05 (owner): MikroTik delivery runs through netinstall, served by selected
MikroTiks.** Implemented as §2.1. Consequences: the bench is a RouterOS device running the
`netinstall` package; `keep-old-configuration=no` and a pinned `version=` are mandatory entry
fields; the Linux bench stays as an uplink-down fallback only. Changing stage 1 remains a
re-netinstall — that is now a routine bench action, not an objection.

**D1a — DECIDED 2026-12-05 (owner): do not pin a build; take the latest stable from MikroTik
for the models we hold.** Implemented in `tools/fetch-routeros-packages.mjs` and
`POST /api/packages/fetch`:

- The version comes from MikroTik's own channel endpoint
  (`upgrade.mikrotik.com/routeros/NEWESTa7.stable`), not from a hardcoded constant, so a fetch
  always reflects what MikroTik currently ships.
- **What gets fetched is derived from inventory**, not from a list: the live MikroTik fleet
  (`archived_at IS NULL`, manufacturer MikroTik) is grouped by architecture, and each
  architecture pulls `routeros` plus the radio driver that model needs (`wifi-qcom` for
  ax/be, `wireless` for pre-ax). All five MikroTik models currently in inventory are arm64, so
  today that is two files.
- **Every file is verified against MikroTik's published `.sha256` before it is stored.** A file
  with no published checksum is refused outright. Re-running is idempotent: a file already
  present with the right digest is not downloaded again, and one that has been altered on disk
  is re-fetched rather than trusted.

Consequence to keep in mind: the fleet is now on a **moving target by design**. The library
reflects whatever MikroTik published at fetch time, so the version a bench installs is the one
fetched most recently. That is what was asked for; the offsetting safeguard is that every
installed .npk is recorded in `packages` with its version, so "what did we actually flash" is
answerable after the fact. If we ever need reproducibility (a customer dispute, a regression
that tracks to a build), the change is one field — `channel` — plus recording the version at
install time.

**D2 — DECIDED 2026-12-05 (owner): build our own image for OpenWrt units.** Implemented as
§3.1. "Modify what is there" is not available — the overlay is wiped by a reset, and GL's
public builder was withdrawn in Jan 2023 and its UI is not open source. Upstream OpenWrt has a
native `glinet_gl-xe3000` target, so the build is a standard OpenWrt Image Builder run with our
`files/` tree, not a GL fork. Gated on two bench proofs (§3.1) before any customer unit.

**D2a — OPEN: the KAT-K500A.** Its firmware is Katalyst-published only, with no source. Needs
one hardware check (§3.1a) before we know whether the same upstream target applies.

**D2b — OPEN: whether the WireGuard key lives in the image or is fetched.** Keys are per-device,
so a single image cannot carry them — every unit flashed with the same image would share one
private key, which is worse than no tunnel. Resolution: the image carries **no key**; stage 1
fetches the device's own key from the platform by serial, exactly as the RouterOS bootstrap does
(§2.5). The private key therefore never sits in a squashfs a customer can read with `cat`.

**D3 — OPEN: stage-2 payload format — generated apply script instead of `.rsc` export +
`/import`.** Fixes the credential-loss defect and is required for idempotence. Proposed: yes.

---

## 8. Out of scope (deliberately)

- Automatic firmware upgrades on the fleet (`/system/package/update` per device). Fetching the
  library is not pushing it: nothing here installs a package on a router.
- Rolling channels per customer/device. The fetcher supports `stable` (default), `long-term` and
  `testing` as an override (`--channel`), but the platform stores one library per architecture
  and the version column records which build is held.

- Automatic firmware/package lifecycle on reset (packages are stage 2, but "which version we
  standardise on" is a separate decision).
- Zero-touch enrolment of *new* hardware (this spec covers re-provisioning after a reset, which
  is the requirement; enrolment is adjacent and already partly built).
- Anything touching `management.geekitek.com` — this is design and tests until D1–D3 are
  answered and a bench device is nominated.
