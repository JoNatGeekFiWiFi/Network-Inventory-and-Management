# Draft: request to GL.iNet

**Purpose:** ask for what turns the XE3000 from "vendor image we patch" into "firmware we build
and brand". Send to `support@gl-inet.com`, and to a 2B/channel sales contact if one exists.

**Before sending:** fill in `[NAME]`, `[COMPANY]`, `[VOLUME]`. Do not send the volume figure until
it's a number you're willing to be held to — it is the main thing that determines whether they
answer.

**Factual basis** (all measured on our own hardware and from GL's published sources, so every
claim below can be checked):

- Our unit reports `board_name` = `glinet,xe3000-emmc`, from device-tree
  `compatible = "glinet,xe3000-emmc", "mediatek,mt7981"`.
- GL's own published XE3000 image (4.8.5, Nov 2026) carries the **same** compatible string, so
  this board naming is GL's, not a partner's.
- Upstream OpenWrt defines the board as `glinet,gl-xe3000` and has neither `pcie_mhi` nor the
  `qcm` netifd protocol — so we cannot reach the modem on an upstream build.
- GL's `gl-image` source repo (pushed Oct 2026) publishes configs for `gl-mt3600be` only, and
  describes the config that reproduces shipping firmware as *internal/baseline*.

---

## Subject

XE3000 (glinet,xe3000-emmc): request for buildable config + commercial rebrand terms

## Body

Hello,

We are [COMPANY], a [WISP / managed-network operator] running MikroTik and GL.iNet hardware for
business customers. We are standardising on the XE3000 class for cellular sites — we currently
operate [N] GL-derived units and expect to deploy [VOLUME] more over the next [TWELVE] months.

We manage these devices centrally, not by hand: our platform provisions them over a WireGuard
tunnel and pushes configuration. That works well on stock GL firmware, and we would prefer to
stay on it rather than fork.

We have two concrete requests.

**1. A buildable configuration for this board.**

We would like to build the XE3000 firmware ourselves from the `gl-image` source you publish.
Today `gl-image` ships configs for `gl-mt3600be` only (4.8.7 / 4.9.0). Our hardware reports
`board_name` = `glinet,xe3000-emmc`; your own published 4.8.5 image carries the same compatible
string (`glinet,xe3000-emmc`), so we believe this is a standard GL board.

Specifically:
- A `.config` for `glinet,xe3000-emmc` equivalent to your shipping baseline, including the
  proprietary components — in particular `pcie_mhi` and the `qcm` netifd protocol. We are aware
  your public repo distinguishes `open-source` (proprietary modules excluded), `baseline`
  (internal), and `ccs-validation`; we are asking about a licensed path to something that
  actually brings the 5G modem up.
- Confirmation of which source tag corresponds to 4.8.5.

We are not asking you to open-source anything. We are asking how a commercial customer builds
the firmware that runs on their own devices.

**2. Terms for a branded build.**

We want our customers to see our brand, not GL's, in the admin interface and the default
hostname. Please advise:
- Whether a rebranded build is permitted under a commercial agreement, and at what cost or
  volume threshold.
- Whether the licence permits us to distribute such firmware to our customers alongside hardware
  we have purchased, and what attribution you require.

We are asking rather than assuming, because we would rather do this properly than reskin your
UI and hope.

**What we have already confirmed ourselves,** so you can skip the basics: the image format
(`sysupgrade` tar with `CONTROL`, FIT kernel, xz squashfs), that `ucert` is absent on shipping
units so signature checks are advisory, and that `/etc/uci-defaults` in the squashfs is the
correct first-boot hook. We have a working provisioning integration on stock firmware today.

**One security point we would like your view on.** Our units run OpenWrt 21.02-SNAPSHOT
(EOL May 2023) with `libopenssl` 1.1.1q (EOL Sept 2023), on kernel 5.4.211. We can see you are
still patching — the kernel image is dated June 2026 and `dropbear` is 2024.86 — so we assume
this is deliberate rather than neglect. Is a base upgrade (23.05 or later) on your roadmap for
this hardware, and is there anything we can do to help test it?

That last question matters more to us than the rest: we are accountable to our customers for the
security of these devices, and an EOL foundation is the kind of thing an audit notices.

Thank you — happy to provide any device detail, `supout`-equivalent output, or test access you
need.

[NAME]
[COMPANY]
[CONTACT]
