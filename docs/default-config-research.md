# Replaced factory defaults: how MikroTik and OpenWrt actually behave

**Status:** research complete, decisions pending · **Date:** 2026-12-05
**Question:** can we ship a router whose *reset button* brings it back configured for us?

Short answer: **yes on MikroTik, and it is an officially supported feature that we are
under-using. On OpenWrt the honest answer is "only if we flash our own firmware image" —
there is nothing writable that survives a reset.**

Everything below is from vendor primary sources (MikroTik manual, OpenWrt source tree and
wiki, GL.iNet docs and firmware packages). Sources are listed per claim, with a full list at
the end. Where I could not confirm something from a primary source I say so rather than
guess; those items are collected in "Still needs a bench test".

---

## 1. The survivor matrix

This is the whole problem in one table.

| What you put on the router | MikroTik after reset button | OpenWrt after factory reset |
|---|---|---|
| The config we wrote at the bench (normal settings) | **Gone** | **Gone** (overlay erased) |
| A saved backup/archive file on the device | **Gone** (files survive, but nothing restores them) | **Gone** (overlay erased) |
| A script installed as the *default configuration* | **Survives, and re-runs on every reset** | **Survives only if baked into the firmware image** |
| A first-boot hook (`/etc/uci-defaults/…`) baked into ROM | n/a | **Survives** (and re-runs after a reset) |
| RouterBOOT / bootloader settings | **Survive** (independent of RouterOS config) | n/a (U-Boot recovery only) |
| Users and passwords | **Gone** — admin goes back to the sticker password | **Gone** — back to no root password |

The asymmetry is the entire design constraint: **MikroTik has a first-class "default
configuration" slot that replaces the factory default. OpenWrt does not — its equivalent is
the firmware image itself.**

---

## 2. MikroTik / RouterOS

### 2.1 The mechanism: `custom-script`

RouterOS keeps its default configuration as a *script on flash*, not as a binary blob and not
in the bootloader:

> "The default configuration is a script stored on the device. RouterOS runs it after an
> installation and after a configuration reset, unless the reset uses `no-defaults=yes` or
> `run-after-reset`."
> — manual.mikrotik.com, *Default configurations*

`/system/default-configuration/print` exposes three fields: `script` (the factory one),
`caps-mode-script`, and — the important one — **`custom-script`**:

> "`custom-script` is a custom default configuration script installed with Netinstall or
> TR-069. It replaces the script supplied with RouterOS and is empty when none is installed."
> — manual.mikrotik.com, *Default configurations*

The CLI reference states the replacement is total:

> "Removes the configuration, reboots the router and applies the default configuration (or the
> custom default configuration script, if one is installed)."
> — manual.mikrotik.com, *CLI reference: system/reset-configuration*

And it is re-run forever, not once:

> "The script stays on the device through RouterOS upgrades and is used after each
> configuration reset, until the device is reinstalled with another script or without one."
> — manual.mikrotik.com, *Netinstall for Linux*, option `-s`

So the product requirement — "hold reset, it comes back as ours" — is a supported MikroTik
feature. **Our existing generator already targets this slot** (`provision-node/provision-node.sh`
runs `netinstall-cli -r -s default.rsc`), which is the right instinct. What is wrong is what
the script *does* (§4), not where it is installed.

### 2.2 Netinstall flags, correctly

The bench script's comment is wrong about one flag and unproven about another.

| Flag | Really means |
|---|---|
| *(no flag)* | **Keep existing config** — Netinstall reads it out before formatting and writes it back. This is the default. |
| `-r` | Apply the **default** configuration after install |
| `-e` | Apply an **empty** configuration |
| `-s <file>` | Install a **custom default-configuration script** (our hook) |
| `-sm <file>` | **Mode script** — runs *once*, first boot after install, *before* the config script, then deletes itself |
| `-b` | Remove the branding package |
| `-k <file>` | **License key — not "keep".** The provisioning script's comment `-r reformat, -s apply config script` is fine, but anyone reading `-k` as "keep" is reading the old advice. |

`-r` and `-e` cannot be combined. `-s` and `-sm` are independent and can both be used.

**Why `-sm` matters and we are not using it:** it is the documented place to "set device-mode,
protected RouterBOOT and other settings during deployment" — the one-shot, never-repeated
hardening that must *not* live in a script that runs on every reset. That is exactly the
distinction between "lock the bootloader down" (once, at the bench) and "phone home" (every
reset).

### 2.3 Reset button modes

From manual.mikrotik.com *RouterOS configuration reset* and *RouterBOOT*:

| Hold at power-on | Result |
|---|---|
| ~3 s, released before LED | Loads **backup RouterBOOT** (recovery for a bad bootloader flash) |
| Until LED **flashes** (~5 s) | **Reset configuration** — runs default/custom script |
| +5 s more, LED **solid** (~10 s) | **CAPs mode** (`/system/reset-configuration caps-mode=yes`) |
| +5 s more, LED **off** (~15 s) | **Etherboot / Netinstall** |

Two operational consequences:

1. **The button has no `no-defaults` variant.** A person cannot hold the button in a way that
   produces a blank router — *except* on Wireless Wire kits, where 10 s "removes the
   configuration completely". Blank-router recovery is a CLI/WinBox action only.
2. **The button restores whatever is in the default-configuration slot.** MikroTik's docs prove
   this for a *software* reset verbatim ("If a custom default configuration script is
   installed… the reset runs that script"). For the *button* the docs say only "the device
   starts with the default configuration". The two are the same code path; a bench test should
   confirm it once (§7).

### 2.4 What a reset does to users, and the escape hatch

> "Users are removed and admin gets its default password back; files are kept."
> — manual.mikrotik.com, *CLI reference: system/reset-configuration*

Escape hatch: **unless `skip-backup`**, a reset first writes `auto-before-reset.backup`:

> "Before the reset, the router saves the old configuration to `auto-before-reset.backup`, so a
> reset made by mistake can be undone by restoring it."
> — manual.mikrotik.com, *Configuration management*

This matters enormously for us: **a router that came back wrong on the bench can be
un-bricked by restoring the pre-reset backup** — but only while someone has physical access,
because the backup lives on the device. It is a bench safety net, not a remote one.

### 2.5 Generations: what actually differs

Not the reset semantics — those are the same across generations. What differs is **which
wireless menu the script must talk to**, which is a package question:

| Generation | Example | Wireless package | Menu the script must use |
|---|---|---|---|
| mipsbe, 802.11n/ac | hAP ac lite | `wireless` (mandatory, no choice) | `/interface/wireless` |
| arm, 802.11ac | RB3011, hAP ac² | `wireless` **or** `wifi-qcom-ac` (our choice) | either — must detect |
| arm64, 802.11ax+ | hAP ax2/ax3 | `wifi-qcom`/`wifi-qcom-be`, legacy "not possible" | `/interface/wifi` |

Package naming history: the menu was `wifiwave2` before RouterOS **7.13** and `wifi` from 7.13
on; the driver packages are `wifi-qcom` (ax+), `wifi-qcom-ac` (optional ac),
`wifi-mediatek` (arm), `wifi-qcom-be` (be). `wireless` conflicts with `wifi-qcom`/`wifi-qcom-ac`
— they cannot both be active. `wireless` is *legacy but not removed*.

**The trap:** an import stops at the first line that fails. A script containing`/interface/wifi set …` on a hAP ac lite (which has no such menu) does not degrade gracefully —
**everything after it never runs.** Since our firewall/users/phone-home blocks come *after*
the WiFi block, a wrong-platform script produces a router with no firewall, no management
user, and no phone-home. That is precisely the "worse than a stock router" outcome.

MikroTik's own answer to this is instructive and worth copying: **it does not ship one universal
script.** `custom-script` is empty by default and each board carries a default script matching
the package it shipped with. The wireless variant (`RouterMode.txt`, RouterOS 7.7rc5) talks to
`/interface wireless`; ax-class boards carry a `wifi` variant. It also *waits* for the radios
rather than assuming them:

```
:while ([/interface wireless print count-only] < 1) do={ … }
:log warning "DefConf: Unable to find wireless interface(s)"
```

The lesson for us: **do not write one script that tries every platform.** Either know the
platform at generation time (we do — the device record says which model it is) or leave WiFi to
stage 2 where the router itself can be asked what it has.

### 2.6 Safety: MAC access is the real fallback

> "The default configuration allows MAC Telnet and MAC WinBox only on the interfaces in the LAN
> interface list… Without the default configuration, they are allowed on all interfaces. The
> MAC ping server is on by default."
> "IP firewall rules do not stop them."
> "MAC Telnet is not encrypted."
> — manual.mikrotik.com, *mac-server*

This is the load-bearing safety fact. **When we replace the default config, we replace the thing
that scopes MAC access** — the `LAN` interface list. If our default config does not
re-establish `interface list member … list=LAN` for the LAN ports, MAC access widens to *all*
interfaces (including WAN) rather than narrowing. So:

- Every custom default config **must** populate the `LAN` interface list, or MAC access is
  effectively un-scoped.
- That same `LAN` list is our physical-rescue guarantee: a person on site with a laptop plugged
  into a LAN port can always winbox over MAC, even if every IP, firewall rule, or bridge in our
  config is wrong. This is the fallback the brief asked for and it costs one line per port.

Hardening knobs, in increasing severity (all in `/system/routerboard/settings`, stored in the
bootloader, **not** touched by Netinstall and **not** reset by a config reset):

- `protected-routerboot=enabled` — disables serial input, **disables etherboot/Netinstall**, and
  stops the reset button changing boot mode. MikroTik's own warning: "If you lose the RouterOS
  password, recovery requires a full device reformat with the reset button timing procedure."
  It also means **we can no longer reinstall over the network** — a real cost, not a free win.
- `reformat-hold-button` / `-max` — makes the "wipe everything" hold a narrow time window so it
  cannot be triggered by accident. Introduced RouterBOOT 3.38.3.
- `enable-jumper-reset=no` — kills the legacy jumper hole.
- `preboot-etherboot` + `preboot-etherboot-server=<our bench IP>` — a bootloader-level
  Netinstall window that exists *before* RouterOS starts. MikroTik documents this as "any device
  can be reinstalled remotely without accessing RouterOS or holding the reset button". This is
  the single most valuable recovery feature for a fleet, and it is BIOS-resident so a RouterOS
  downgrade cannot remove it.

Also relevant: on RouterOS ≥ 7.17, **device-mode** can block `/system routerboard settings`
entirely (the `routerboard` feature is off by default), and container features need device-mode
changes. Device-mode is a one-way-ish door and belongs in `-sm`, never in the reset script.

### 2.7 Startup schedulers and phone-home

> "`startup` — Run during system startup. With `interval=0s` the entry runs once on each startup."
> "Startup runs happen before interfaces are up and before the DHCP client has an address."
> — manual.mikrotik.com, *CLI reference: system/scheduler*

Confirmed: a `start-time=startup interval=0s` scheduler runs on **every** boot, including the
boot after a reset — but *before* networking exists, so the phone-home script must wait for an
address rather than assume one. MikroTik documents the pattern explicitly (*Startup delay*):
wait for interfaces, log if they do not appear.

A scheduler created at runtime does **not** survive a reset; it survives only because the
default script recreates it.

### 2.8 Driving all of this from a MikroTik instead of a Linux bench

The `netinstall` package makes a RouterOS device a Netinstall server for other devices on the
same Layer 2. This removes the Linux box from the bench. It exposes **the same two hooks** as
`netinstall-cli`, as fields on a `/tool/netinstall` entry:

| `netinstall-cli` | netinstall package entry | Meaning |
|---|---|---|
| `-s <file>` | `script-file` | Custom default-config script → `custom-script`. "The script stays on the device through RouterOS upgrades and is used after each configuration reset, until the device is reinstalled with another script or without one." |
| `-sm <file>` | `mode-file` | Runs **once**, first boot, before the config script, then deleted. Documented for "device-mode, protected RouterBOOT and other settings during deployment." |
| `-r` | `apply-default-configuration=yes` | Apply `/system/default-configuration/script` after install |
| *(no flag ⇒ keep)* | `keep-old-configuration` — **default yes** | Read the device's config before formatting and restore it afterwards |
| `-e` | `keep-old-configuration=no` + no script | Start empty |
| `-m` / `-o` | `install-once=yes` | Don't re-install a device already done |
| `--mac` | `mac-address` | Answer only this device's BOOTP requests |
| *(n/a)* | `wait=yes` + `/tool/netinstall/devices/install numbers=N` | Park the device in Etherboot until a human says go |

Differences that matter for us — these are costs of the choice, not footnotes:

1. **It downloads packages from MikroTik's server, so it needs Internet and working DNS.**
   `netinstall-cli` serves local `.npk` files and needs neither. Our bench already needs
   Internet (the router phones home on first boot), so this is acceptable — but a bench with a
   bad uplink can no longer install RouterOS.
2. **Default is "latest version of the update channel", not a pinned build.** Decision
   (2026-12-05): **we take the latest stable deliberately** — the platform fetches it from
   `upgrade.mikrotik.com/routeros/NEWESTa7.stable` and keeps the library in step with inventory
   (`tools/fetch-routeros-packages.mjs`, `POST /api/packages/fetch`). The trade is accepted with
   eyes open: a bench run installs whatever MikroTik published most recently, so "what did we
   flash last month" is answerable only from the `packages` table. Keep that table honest — it is
   the record. Pre-seeding with `/tool/netinstall/cache/add arch=arm64 version=… packages=…`
   remains available if a specific build is ever needed.
3. **The cache needs room for every architecture we install.** On devices with a flash
   directory the cache lives in **RAM**; elsewhere on storage. A small router cannot hold arm64
   + arm + mipsbe package sets at once — pick the bench router for storage, or point
   `cache-directory` at USB.
4. **`keep-old-configuration` defaults to yes.** A bench that forgets to set it to `no` will
   faithfully preserve whatever broken config the unit arrived with. This is the most likely way
   to get a "provisioned" router that is not provisioned.
5. **Entries are per-interface and answer any BOOTP request** on that interface. Entry discipline
   (`install-once`, `mac-address`, disabling the entry after a run) is what stops a neighbouring
   router being wiped.

Two-step runs are worth using for anything not fully trusted: `wait=yes`, let devices park in
Etherboot, then release with `/tool/netinstall/devices/install numbers=N`.
`/tool/netinstall/devices/print` shows MAC, interface, state, version and arch per device — the
confirmation a bench operator needs before pulling power.

**Remote recovery, honestly scoped.** A netinstall-package router can act as a recovery server
for devices with `preboot-etherboot-server` pointing at it: enable an entry, reboot the target,
it reinstalls over the network. MikroTik's own warning:

> "Disable the Netinstall entry, or limit it with mac-address and install-once, when the
> recovery is done. Otherwise the device is reinstalled on every reboot."

This only helps where **we control a second MikroTik in the same Layer 2** as the target — POPs
and multi-router sites. It is not fleet-wide remote recovery for a lone router at a customer
site, and must not be sold as such.

### 2.9 FlashFig, and a documentation claim worth testing

The netinstall package also carries **FlashFig**: a factory-fresh RouterBOARD has flash-boot
enabled by default, and a FlashFig server pushes an `.rsc` to it in "about three seconds" with
no reformat. `allow-flashfig` turns it on per interface.

Its limits are severe for our purpose: **the config file is capped at 4000 bytes**, and "run-time
errors are not visible". It is also an import, not the default-config slot, so it is not a
candidate for the bootstrap.

But the docs make a claim I do not trust yet:

> "If the RouterOS `reset-configuration` command is used later (or configuration reset using the
> Reset button), FlashFig configuration is loaded."

Read alongside "After every system reset… flash boot mode is initiated", my interpretation is
that a reset *re-arms flash-boot mode*, so a router on a segment with a live FlashFig server gets
re-flashed — not that the FlashFig config is stored as the device default. If the former, a live
FlashFig/netinstall entry on a customer LAN is a re-provisioning hazard; if the latter, FlashFig
is a second reset-survival path worth studying. **Needs a bench test (§7.7); no design should
depend on it until then.**

---

## 3. OpenWrt / GL.iNet

### 3.1 What a factory reset destroys

`/sbin/firstboot` is one line calling `/sbin/factoryreset`, which erases the `rootfs_data`
volume: mounted → recurse `/overlay/upper` and unlink everything; unmounted (NAND/UBI) → poison
the volume header so the next mount reformats it. Its own confirmation text: *"This will erase
all settings and remove any installed packages."*

**Everything we would write at runtime is in that overlay.** `/etc/config`, root password,
Dropbear host keys, installed packages — all gone. What remains is the read-only squashfs
(`/rom`) plus a fresh empty overlay.

### 3.2 `/etc/uci-defaults` — the correct hook, and *why*

This is the mechanism the brief asked about, and the answer is yes, with a subtlety that makes
it work:

```sh
uci_apply_defaults() {
	. /lib/functions/system.sh
	cd /etc/uci-defaults || return 0
	files="$(ls)"
	[ -z "$files" ] && return 0
	applied=""
	for file in $files; do
		( . "./$(basename $file)" ) && applied="$applied $file"
	done
	uci commit
	sync
	rm -f $applied
}
```
— `package/base-files/files/etc/init.d/boot` (OpenWrt `main`)

Verified behaviour:

- Runs from `/etc/init.d/boot` (`START=10`) on **every** boot, but is a no-op once the directory
  is empty.
- A script that **exits 0 is deleted**; one that **exits non-zero is kept and retried**.
- Scripts live in `base-files`, i.e. they are **installed into the image**, and the `rm` above
  happens in the merged overlayfs view — so it leaves a whiteout in the *overlay* and never
  touches the `/rom` inode.
- Therefore: **bake the script into the firmware image and a factory reset makes it reappear
  and re-run.** That is the OpenWrt equivalent of RouterOS's `custom-script`.

The corollary is brutal and worth stating plainly: **if the script is not in the image, there
is no hook.** Writing it to a running router puts it in the overlay, which the reset deletes.
There is no "config partition" to fall back on today — see §3.5.

### 3.3 Delivery options, compared

| Option | Survives reset | Survives sysupgrade | Scope | Cost |
|---|---|---|---|---|
| **(a) Image Builder with `files/etc/uci-defaults/…`** | **Yes** | Yes (both `-n` and keep-config) | Per target/arch/profile — one image per hardware family | Rebuild per OpenWrt point release; must re-apply on every vendor firmware update |
| (b) Script placed on the running router (`/etc/uci-defaults`) | **No** | Yes | Per device | Trivial, and worthless for this purpose |
| (c) Restore a config archive (`sysupgrade -r`) | No | n/a | Per device | Cannot be automated without a hook that already survived |
| (d) GL.iNet vendor mechanisms | No (overlay wipe) | Yes | Per device | Vendor-specific |

Confirmed for (a): Image Builder's `FILES=<dir>` is copied into the target rootfs during
`prepare_rootfs` (`target/imagebuilder/files/Makefile`, `include/rootfs.mk`), and `PROFILE=`
selects the device. So a file at `files/etc/uci-defaults/99-netinv` lands in squashfs and is
therefore ROM-resident.

Cross-option note that affects our fleet: `sysupgrade` with *keep settings* carries leftover
overlay files — including un-run `/etc/uci-defaults` scripts — into the new system. A partially
written script in the overlay can therefore **survive an upgrade and run later**. Any push we
do at runtime must be either complete or absent; never leave a non-zero-exiting script behind
(it will be retried forever, every boot).

### 3.4 GL.iNet, and the problem with our specific units

GL.iNet's firmware is OpenWrt 4.x-derived with **its own layer on the same hook**. From the
`gl-sdk4-base-files` package contents:

```
etc/uci-defaults/01_gl_system
etc/uci-defaults/02_gl_wifi
etc/uci-defaults/03_gl_irqbalance
etc/uci-defaults/network_gl          # sets lan 192.168.8.1, guest 192.168.9.1
etc/uci-defaults/zzzz_gl_init_done   # uci set glconfig.general.inited=1
etc/config/glconfig
etc/rc.button/reset
```

Two consequences:

1. **Their scripts are guarded** by `[ "$(uci -q get glconfig.general.inited)" = "1" ] && exit 0`.
   That flag lives in the overlay, so a factory reset clears it and the whole GL default set
   re-runs. Same mechanism, same robustness — good news.
2. **Our script must not touch `glconfig.general.inited`**, and should not depend on GL
   defaults having run. Lexically `99_netinv` sorts *before* `zzzz_gl_init_done`, so ours runs
   *mid-sequence*, after `network_gl` but before GL's final "we are initialised" marker.

Reset behaviour on GL: web UI *SYSTEM → Reset Firmware → Delete All and Reboot*; the button
handlers in `gl_util.sh` use `SEEN >= 8` for factory reset and `>= 3` for network-only reset
(so GL gives you a "reset the network, keep everything else" action that stock OpenWrt lacks —
useful, and also a way a customer can lose our WAN settings without doing a full reset).

Recovery for a wedged GL unit: **U-Boot web recovery** — hold reset while powering on, unit
serves `http://192.168.1.1`, upload firmware over the browser. This wipes settings and
plugins but needs no working OpenWrt. It is our true last resort on these devices.

**The XE3000/KAT-K500A complication.** The XE3000 is the GL-XE3000 "Puli AX" (Wi-Fi 6 5G,
6400 mAh battery; reset 5 s = network, 10 s = factory). The **KAT-K500A appears to be a Katalyst
rebrand whose firmware is published by Katalyst, not GL** (versioning tracks GL 4.x —
4.7.17 / 4.7.16 / 4.4.16). If that holds, then *the image we would have to build is a Katalyst
image*, and GL's build instructions and package feeds may not apply. I am marking this
**unconfirmed from a vendor primary source** — but it is the single biggest unknown on the
OpenWrt side, because it decides whether option (a) is "rebuild a GL image" or "rebuild a
third-party image with no source".

### 3.5 The one thing that might change the answer

OpenWrt `main` now creates a **`provisioning` UBI volume** on sysupgrade by default, described as:

> "create provisioning partition to keep sensitive data across factory resets. This is the
> default."

Commit `725a1dc5` ("base-files: create the provisioning partition on sysupgrade by default",
2026-09-13) flipped the default and added `--no-provisioning`. `lib/upgrade/nand.sh`
creates it with `ubimkvol -N provisioning -s 131072` before the kernel/rootfs volumes so their
IDs stay stable.

**Critical caveat, verified:** in the tree I searched, the volume is *created* and nothing in
`base-files` or `fstools` yet `mount()`s or reads it for configuration. So as of this research
it is forward-looking infrastructure, not a usable config store. Plus it is UBI/NAND-only — no
help on NOR or eMMC devices. **Do not design on this yet.** I would revisit it in a release
or two.

---

## 4. The existing generator, critiqued

`domains/network.js` → `renderDefaultConfig(d)`. The strategy is right; the specifics would
strand routers. Ordered by severity:

1. **The restore path cannot restore what matters.** It fetches the latest backup and
   `/import`s it. But our backups are **`.rsc` text exports**, and RouterOS documents that an
   export omits defaults and contains **no users or passwords**. So after a "successful"
   restore the router has no admin password from the backup — while the script that just ran
   *also* deleted the scheduler, believing it had finished. Worst case: config restored, no
   credentials, no retry. **This is the highest-severity defect in the file.**
2. **`/interface/wifi` is assumed.** On `wireless`-package devices the import dies at that line
   and *everything after it* — users, firewall, phone-home — never applies. §2.5.
3. **WAN DHCP renewal will break — one word is missing.** The generator accepts
   `connection-state=established,related`, then drops everything else inbound on `ether1`.
   DHCP client traffic is **untracked**, so it matches neither state and hits the drop rule.
   MikroTik's own default config (RouterOS 7.7rc5 `RouterMode.txt`, fetched from the manual)
   is explicit about this — every one of its input chains starts:
   `filter add chain=input action=accept connection-state=established,related,untracked`.
   The `untracked` is there for DHCP. Our rules omit it, so a router can lose its lease on
   renewal and, with it, the phone-home path that is supposed to make this self-healing.
   (Note: older defconf revisions used explicit `udp dst-port=68` accepts; current ones rely
   on `untracked`. Either works; omitting both does not.)
4. **The `LAN` interface list is never populated** (§2.6). MAC-winbox/MAC-telnet scope silently
   widens to all interfaces, and we throw away the physical rescue path. MikroTik's own defconf
   shows the intended shape: it never names interfaces in firewall rules, it uses
   `in-interface-list=!LAN` — so the list is the single pivot for both security and recovery.
5. **Secrets are baked into the default script** — device password, WiFi PSK, WireGuard private
   key. `custom-script` is readable by `/system/default-configuration/custom-script/print`, so
   anyone with a login (including the read-only tech account we create) can print every secret
   on the box, and a leaked `.rsc` is a leaked fleet.
6. **The management overlay is emitted conditionally, so most resets lose it.** The WireGuard
   block is gated on `mgmt_overlay === 'WireGuard'`, and for a device on ZeroTier — or with no
   overlay set at all — nothing is emitted. Of the seven devices in inventory today, two are on
   ZeroTier and one has no overlay, so for three of seven a reset would come back with **no
   management path at all**. That is the worst outcome in this list, because it is the one that
   needs a site visit. (Overlay choice is settled in the spec: WireGuard default, and every
   default config brings a management path back regardless of the old setting.)
7. **No `/ip service` lockdown and no identity beyond a name**, no `device-mode`, nothing in
   `-sm`. The hardening that must happen once is missing entirely.
8. **Not idempotent, not revertible.** A flat script with `/ip dhcp-client add` and
   `/ip firewall filter add`, re-run on a router that already has our config, duplicates
   everything. MikroTik's stock default configs wrap the entire body in
   `:if ($action = "apply")` / `:if ($action = "revert")` — verified in the shipped
   `RouterMode.txt` — precisely so the same script can install *and* cleanly remove itself.
   That structure is also what makes `/system/default-configuration` removable.
9. **Rule ordering is by luck, not by construction.** Firewall lines are emitted in the order
   they appear in the source's `L.push` calls, with no `place-before` discipline, so any later
   edit can silently reorder a security decision.

---

## 5. Recommendation

Both platforms reduce to the same two-stage shape, which is also what makes them consistent
with `lib/configtemplates.js` and `lib/openwrt-gps.js`:

**Stage 1 — a small, secret-free bootstrap that survives the reset.** Its only job is: bring up
WAN, get an address, identify itself, and ask the platform what it should be. It is:
- RouterOS: the `custom-script` (installed with `-s`).
- OpenWrt: `/etc/uci-defaults/99-netinv`, baked into an Image Builder image.

**Stage 2 — the platform answers with the real configuration**, keyed to the serial, applied
as *commands* rather than an imported export. This is where per-device intent lives, sourced
from the same declarative template rows that drift detection already reads, so "what we ship"
and "what we check" cannot disagree.

Why split it this way:
- **No secrets at rest on the device.** The bootstrap holds a token and nothing else, so
  `custom-script/print` and a leaked `.rsc` are no longer a fleet compromise.
- **WiFi/package differences become a server-side decision**, not a script that dies on the
  wrong menu.
- **Changing the bootstrap means re-netinstalling.** Keeping it dumb keeps that rare. Everything
  that will need to change often lives in stage 2.

### MikroTik: adopt it, with the hardening moved to `mode-file`

Transport is the **netinstall package on a MikroTik we already manage** (§2.8), not a Linux
bench: `script-file` carries the bootstrap, `mode-file` carries the one-shot lockdown
(device-mode, `reformat-hold-button`, `preboot-etherboot` pinned to the recovery server).
Do **not** enable `protected-routerboot` by default: it disables Netinstall, i.e. it removes
our own recovery path, for a threat we have not established.

### OpenWrt: build our own image — DECIDED, with conditions

You cannot modify the existing firmware in a way that survives a reset (§3.1 of the research),
and GL's public builder was withdrawn in January 2023 with a commercial-licence condition on
the UI. But **upstream OpenWrt defines `glinet_gl-xe3000` natively** in
`target/linux/mediatek/image/filogic.mk`, with the 5G modem reached over standard QMI (`uqmi`).
So the build is a normal OpenWrt Image Builder run with our `files/` tree — our image, our
rules, no GL licensing question.

Conditions before a customer unit: prove the U-Boot recovery path accepts an unsigned upstream
image on that model, and prove the modem registers and passes traffic on our carrier. Both are
on the bench-test list (§7.7–7.8). The KAT-K500A is still unverified (§3.1a) and there is no
OpenWrt device in inventory today, so nothing is blocked on this yet.

### Management overlay: WireGuard is the default

Settled in the spec (§2.0). The decisive point is not performance but identity: a WireGuard key
is ours and survives any number of resets, while a ZeroTier node identity is generated on the
device — and on OpenWrt lives under `/var`, which is RAM — so a reset or even a reboot can
leave a router needing manual re-approval in a web console. For a system whose whole purpose is
"it comes back by itself", that is disqualifying. ZeroTier support stays for the devices already
on it.

---

## 6. Decisions

**Decided (2026-12-05, owner):** MikroTik provisioning runs through the **netinstall package on
selected MikroTik routers**, not a Raspberry Pi running `netinstall-cli`. Recorded in §2.8;
consequences folded into the spec.

**Still open:**

1. **RouterOS: build policy — DECIDED.** We follow MikroTik's **stable** channel and let the
   library follow the fleet (see §2.8 and `docs/default-config-spec.md` D1a). What this costs:
   the fleet is on a moving target by design, and the `packages` table is the only record of
   what a given unit was installed with. Long-term and testing channels are available as an
   override but are not defaults.
2. **OpenWrt: do we build and flash our own images at all?** That is a policy change (we would
   own firmware distribution, and a bad image is a U-Boot-recovery trip). If the answer is no,
   then on OpenWrt the realistic deliverable is "a bad-reset is fixed by a push from the
   platform", not "the reset restores us" — and I would rather say that out loud than
   half-build it.
3. **What must be true before a router is allowed to leave the bench with our default?**
   I would propose: MAC access proven on a LAN port, the overlay/WAN reachable, and a phone-home
   recorded in the platform — i.e. the unit proves it can be recovered *before* it ships.

---

## 7. Still needs a bench test

One test device each, documentation-range values, timed rollback, per the house pattern. In
priority order:

1. **Button reset honours `custom-script`** on real hardware (hAP ax2, and one `wireless`-package
   device such as a hAP ac lite). Docs prove it for a software reset; the button is inferred.
2. **Whether the button reset writes `auto-before-reset.backup`** — our bench safety net. Docs
   say a reset saves it; forum reports say the button skips it. Contradictory.
3. **Import behaviour on a missing menu** — confirm `:do … on-error={}` actually contains the
   failure inside a script, so a wrong-platform block cannot kill the rest of the config.
4. **ROM `uci-defaults` re-runs after a GL factory reset** on the XE3000, and whether
   `glconfig.general.inited` really returns to unset.
5. **Failsafe window on the XE3000** — how long we actually have, and whether GL's button
   handler can be used to skip straight to a shell.
6. **KAT-K500A: what firmware can be flashed** (`cat /etc/glversion`, `ubus call system board`,
   diff `/etc/uci-defaults` against the GL package). This gates §3.1a.
7. **Whether a stock-GL U-Boot will accept an upstream OpenWrt image on an XE3000.** This is the
   single highest-risk unknown in the OpenWrt decision: our image is not GL-signed, and if their
   recovery only accepts vendor firmware then a bad build is a return-to-vendor unit rather than a
   ten-minute fix. Test on a bench unit *before* any customer hardware, with the vendor image on
   hand to restore.
8. **The modem under upstream OpenWrt** — 5G registration and data on our carrier via `uqmi`,
   and Wi-Fi throughput sanity, since neither is GL's tuned stack.

---

## 8. Sources

URLs as fetched on 2026-12-05. `manual.mikrotik.com` is the current manual (pages show
"Version: 7.26"); `help.mikrotik.com` is the frozen legacy wiki.

**MikroTik**
- https://manual.mikrotik.com/docs/getting-started/configuration-management/ — startup delay
  pattern, safe mode, "import stops at the first failure", `auto-before-reset.backup`
- https://manual.mikrotik.com/docs/getting-started/configuration-management/default-configurations/
  — `script` / `caps-mode-script` / `custom-script`, "runs it after an installation and after a
  configuration reset", per-board config types
- https://manual.mikrotik.com/docs/getting-started/configuration-management/routeros-configuration-reset/
  — button timings, jumper, "or with the custom default configuration, if one is installed"
- https://manual.mikrotik.com/docs/cli-reference/system/default-configuration/ — field definitions
- https://manual.mikrotik.com/docs/cli-reference/system/reset-configuration/ — `keep-users`,
  `no-defaults`, `skip-backup`, `run-after-reset`, `keep-apps`, `shutdown`; "users are removed…
  files are kept"
- https://manual.mikrotik.com/docs/getting-started/installation-and-upgrade/netinstall/ — what it
  erases/keeps, Etherboot entry, license/RouterBOOT untouched
- https://manual.mikrotik.com/docs/getting-started/installation-and-upgrade/netinstall/netinstall-linux/
  — `-r`, `-e`, `-b`, `-s`, `-sm`, `-k`, `-m`/`-o`, `-c`, `--mac`
- https://manual.mikrotik.com/docs/getting-started/installation-and-upgrade/netinstall/netinstall-package/
  — `script-file`, `mode-file`, `apply-default-configuration`, `keep-old-configuration` (default
  yes), `install-once`, `mac-address`, `wait`, `version`, `extra-packages`, `ip-range`,
  `cache-directory` / `cache/add`, and the Preboot-Etherboot recovery warning
- https://manual.mikrotik.com/docs/management-tools/flashfig/ — flash-boot default since
  March 2010, ~3 s push, **4000-byte** config cap, "FlashFig configuration is loaded" after a
  reset, Mode script from 7.22
- https://manual.mikrotik.com/docs/getting-started/installation-and-upgrade/routerboot/ — backup
  booter, reset button's three functions, RouterBOOT setup menu
- https://manual.mikrotik.com/docs/cli-reference/system/routerboard/settings/ —
  `protected-routerboot`, `reformat-hold-button(-max)`, `preboot-etherboot(-server)`,
  `force-backup-booter`, `enable-jumper-reset`, `boot-device`
- https://manual.mikrotik.com/docs/getting-started/installation-and-upgrade/packages/ —
  `wifi-qcom` / `wifi-qcom-ac` / `wifi-mediatek` / `wifi-qcom-be` / `wireless`, the conflict,
  per-architecture filenames, and `zerotier` as an **extra** package
- OpenWrt `target/linux/mediatek/image/filogic.mk` — first-class `glinet_gl-xe3000` and
  `glinet_gl-x3000` device definitions (`DEVICE_DTS := mt7981a-glinet-gl-xe3000`), shared package
  set with `uqmi` / `kmod-usb-net-qmi-wwan`; `include/image-commands.mk` `Build/append-gl-metadata`
- https://manual.mikrotik.com/docs/cli-reference/tool/mac-server/ — LAN-list scoping,
  "IP firewall rules do not stop them"
- https://manual.mikrotik.com/docs/cli-reference/system/scheduler/ — `startup`,
  `interval=0s`, "before interfaces are up"
- https://manual.mikrotik.com/assets/167706790_RouterMode.txt — the shipped RouterOS 7.7rc5
  AP-router default script: `:if ($action = "apply")` / `"revert"` structure,
  `connection-state=established,related,untracked`, `in-interface-list=!LAN`,
  `/interface list member add list=LAN`, the wireless wait loop

**OpenWrt** (source tree at `main`; paths are `raw.githubusercontent.com/openwrt/openwrt/main/…`):
- `package/base-files/files/etc/init.d/boot` — the `uci_apply_defaults` loop, verbatim
- `package/base-files/files/sbin/firstboot`; `github.com/openwrt/fstools`
  `factoryreset.c`, `libfstools/overlay.c` — what a reset erases
- `package/base-files/files/etc/rc.button/reset` — `SEEN >= 5` → factory reset
- `target/imagebuilder/files/Makefile`, `include/rootfs.mk` — `FILES=`, `prepare_rootfs`
- `package/base-files/files/sbin/sysupgrade` — `-P` / `--no-provisioning`, `-n`, `-o`, backup
- `package/base-files/files/lib/upgrade/nand.sh` — the `provisioning` UBI volume (`ubimkvol`)
- `package/base-files/files/lib/preinit/30_failsafe_wait`, `40_run_failsafe_hook`,
  `99_10_failsafe_login` — failsafe reachability, and that `boot` never runs in failsafe
- `package/base-files/files/lib/upgrade/keep.d/base-files-essential` — what a backup always keeps
- Commit `725a1dc534` — "create the provisioning partition on sysupgrade by default" (2026-09-13)

**GL.iNet:**
- https://github.com/gl-inet/imagebuilder — public Image Builder; README: "free for personal use…
  commercial project, you need to obtain a commercial licence"; last commit **2023-01-30**;
  `config/images.json.3.025` profiles stop at the 3.x era (ar750s, mt300n-v2, n300)
- https://forum.gl-inet.com/t/formal-statement-on-gl-inet-software-going-closed-source/33288 —
  GL staff (`alzhao`): "Previously we have a builder to build the exactly firmware as the stock
  firmware… **We removed that builder from github**"; UI/API were never open source
- `gl-inet/gl-infra-builder` — now **404** (the 4.x builder path is gone)
- https://raw.githubusercontent.com/gl-inet/glinet4.x/master/ipq60xx/… — the 4.x `.ipk` set:
  `gl-sdk4-base-files`, `gl-sdk4-zerotier`, `gl-sdk4-tailscale`, `gl-sdk4-keepcfg`, … (no
  `kmod-wireguard` in this tree — that comes from GL's own feed)
- https://docs.gl-inet.com/router/en/4/user_guide/gl-xe3000/ — GL-XE3000 "Puli AX",
  reset 5 s = network / 10 s = factory
- https://docs.gl-inet.com/router/en/4/interface_guide/reset_firmware/ — web UI reset
- https://docs.gl-inet.com/router/en/4/faq/debrick/ — U-Boot web recovery at 192.168.1.1
- https://www.katalystbrand.com/pages/firmware-updates — Katalyst `.bin` firmware for Spark K500A
  (no source tree, no builder published)

**Overlay choice (WireGuard vs ZeroTier):**
- OpenWrt `base-files/Makefile` — `rm -f $(1)/var; $(LN) tmp $(1)/var`: **`/var` is RAM**
- `openwrt/packages` `net/zerotier/files/etc/init.d/zerotier` — `CONFIG_PATH=/var/lib/zerotier-one`,
  generates `identity.secret` on the device, `config_path`/`copy_config_path` options exist only
  to work around the volatile default; `files/etc/config/zerotier` defaults `enabled 0`, `secret ''`
- Zerotier Central membership is authorised per generated node ID (product behaviour, not a doc
  quote — treat as the reason to avoid it for resets, not as a citation)
- RouterOS: `zerotier` is an **extra package**; WireGuard is in the base `routeros` package
  (manual.mikrotik.com *Packages*)
