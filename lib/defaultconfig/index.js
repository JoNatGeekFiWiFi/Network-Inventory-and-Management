// Assembly: a device record plus platform settings become the two artifacts the bench installs.
//
// This module is the seam between "what the platform knows" and "what a router is given". It
// takes plain inputs (a device row, the model row, a settings object) rather than reaching into
// the database, so it can be exercised in tests without a server, and so the same intent feeds
// both the generator and drift detection.
//
// Nothing here talks to a router.

import { portPlan, wirelessStack } from './ports.js';
import { bootstrapScript, configurationScript } from './routeros.js';
import { configurationScript as openwrtConfiguration } from './openwrt.js';
import { checkBootstrap, checkConfiguration, checkOpenWrtScript } from './safety.js';
import { resolveForDevice } from './fleet.js';

export const SCHEMA = 2;

/**
 * Normalise the settings the generator needs. Every endpoint is a setting, not a constant: the
 * platform URL and the tunnel endpoint can be split across services later, so they are read
 * separately and never derived from one another.
 */
export function settingsFrom(get) {
  const s = (k) => { const v = get(k); return v == null ? '' : String(v).trim(); };
  return {
    publicBaseUrl: s('public_base_url'),
    provisionToken: s('provision_token'),
    // Blank means "work it out from the fleet" — resolved per device in buildRouterOS, not here.
    lanAddress: s('prov_lan_address'),
    dnsServers: s('prov_dns_servers'),
    wgEndpoint: s('wg_endpoint'),
    wgServerPub: s('wg_server_pub'),
    wgSubnet: s('wg_subnet'),
    // These units have no wired WAN — cellular only — so every Ethernet port is a LAN port.
    lanPorts: s('prov_lan_ports'),
    // The GL panel's zone. Blank follows the business time zone, then Phoenix.
    // The generator turns the name into the POSIX rule OpenWrt's clock actually uses.
    timezone: s('prov_timezone') || s('time_zone') || 'America/Phoenix',
    // Fleet-wide fallbacks so a unit is never left with only a vendor default:
    //   defaultAdminPassword — used when a device has no admin password of its own;
    //   mgmtSshPubKey        — the management server's key, installed on every unit.
    defaultAdminPassword: s('prov_admin_password'),
    mgmtSshPubKey: s('mgmt_ssh_pubkey')
  };
}

/** Split "host:port" into its parts, tolerating a bare host. */
export function splitEndpoint(endpoint) {
  const raw = String(endpoint || '').trim();
  if (!raw) return { host: '', port: '51820' };
  const m = raw.match(/^\[([^\]]+)\](?::(\d+))?$/);           // [v6]:port
  if (m) return { host: m[1], port: m[2] || '51820' };
  const parts = raw.split(':');
  if (parts.length === 2 && /^\d+$/.test(parts[1])) return { host: parts[0], port: parts[1] };
  return { host: raw, port: '51820' };
}

/**
 * The management overlay for a device, or null when there is not enough to build one.
 *
 * WireGuard is the default (see docs/default-config-spec.md §2.0) — the identity is ours and
 * survives resets, whereas a ZeroTier identity is generated on the device. A device currently
 * marked ZeroTier still gets a WireGuard tunnel built here if its keys exist, because a reset must
 * not come back without a management path; if it has no keys it gets none, and the caller is told.
 */
export function overlayFor(device, settings, prefix = 24) {
  if (device.mgmt_overlay === 'ZeroTier' && !device.wg_private_key) {
    return { kind: 'none', reason: 'This device is managed over ZeroTier and has no WireGuard key, so a reset would come back without a management path. Give it one before relying on this default.' };
  }
  if (device.mgmt_overlay === 'ZeroTier') {
    return {
      kind: 'wireguard',
      reason: 'Device is recorded as ZeroTier but has WireGuard keys; a WireGuard tunnel is built so a reset always brings back a management path. The ZeroTier identity is left alone.',
      privateKey: device.wg_private_key,
      address: device.mgmt_address ? String(device.mgmt_address) + '/' + prefix : '',
      peerPublicKey: settings.wgServerPub,
      endpoint: settings.wgEndpoint,
      ...splitEndpoint(settings.wgEndpoint),
      endpointPort: splitEndpoint(settings.wgEndpoint).port
    };
  }
  if (!device.wg_private_key) {
    return { kind: 'none', reason: 'No WireGuard private key on this device, so no management tunnel is included. It will be reachable on its LAN only.' };
  }
  if (!settings.wgEndpoint) {
    return { kind: 'none', reason: 'The WireGuard endpoint is not configured in Settings, so no tunnel is included.' };
  }
  if (!settings.wgServerPub) {
    return { kind: 'none', reason: 'The WireGuard hub public key is not configured in Settings, so no tunnel is included.' };
  }
  const ep = splitEndpoint(settings.wgEndpoint);
  return {
    kind: 'wireguard',
    privateKey: device.wg_private_key,
    address: device.mgmt_address ? String(device.mgmt_address) + '/' + prefix : '',
    peerPublicKey: settings.wgServerPub,
    endpoint: settings.wgEndpoint,
    host: ep.host,
    endpointHost: ep.host,
    endpointPort: ep.port,
    peerPublicPort: ep.port
  };
}

/** Everything the generator needs about one device, resolved and checked. */
export function buildContext(device, model, settings, extras = {}) {
  const plan = portPlan(device);
  const wireless = wirelessStack(model || {});
  const overlay = overlayFor(device, settings, Number(extras.prefix) || 24);
  // LAN addressing is resolved here, not in settingsFrom, because the right answer depends on the
  // device: its own last-known subnet first, then a manual setting, then what the fleet mostly
  // uses, then a fallback. extras.lanSource reports which of those won.
  const lan = resolveForDevice(device, settings, extras.fleet || null);
  const resolved = { ...settings, lanAddress: lan.lanAddress, dnsServers: lan.dnsServers };
  // A device's own admin password wins; the platform default fills the gap. Without this a unit with
  // no recorded password kept whatever the vendor default was after a reset — printed on its label.
  const effective = (!device.admin_password && settings.defaultAdminPassword)
    ? { ...device, admin_password: settings.defaultAdminPassword, admin_password_source: 'platform-default' }
    : device;
  return {
    device: effective, model: model || {}, plan, wireless, overlay, settings: resolved,
    lanSource: lan.lanSource,
    packages: extras.packages || [],
    comment: extras.comment || ''
  };
}

/**
 * Build both artifacts for a device.
 *
 * Returns {
 *   platform: 'routeros', schema,
 *   bootstrap:      { text, ok, errors, warnings },
 *   configuration:  { text, ok, errors, warnings },
 *   overlay, plan, wireless
 * }
 *
 * `ok` is false when any invariant fails — callers must refuse to serve or install an artifact
 * whose checks failed rather than shipping it and hoping.
 */
export function buildRouterOS(device, model, settings, extras = {}) {  const ctx = buildContext(device, model, settings, extras);
  const boot = bootstrapScript(ctx);
  const conf = configurationScript(ctx);
  const bCheck = checkBootstrap(boot, ctx);
  const cCheck = checkConfiguration(conf, ctx);
  const warnings = [...new Set([...(bCheck.warnings || []), ...(cCheck.warnings || []), ...(ctx.plan.warnings || [])])];
  if (ctx.overlay && ctx.overlay.kind === 'none' && ctx.overlay.reason) warnings.push(ctx.overlay.reason);

  return {
    platform: 'routeros',
    schema: SCHEMA,
    bootstrap: { text: boot, ok: bCheck.ok, errors: bCheck.errors, warnings: bCheck.warnings },
    configuration: { text: conf, ok: cCheck.ok, errors: cCheck.errors, warnings: cCheck.warnings },
    overlay: ctx.overlay ? { kind: ctx.overlay.kind, address: ctx.overlay.address || null } : { kind: 'none' },
    plan: { wan: ctx.plan.wan, lan: ctx.plan.lan, bridge: ctx.plan.bridge, source: ctx.plan.source },
    wireless: ctx.wireless,
    lan: { address: ctx.settings.lanAddress, dns: ctx.settings.dnsServers, source: ctx.lanSource },
    ok: bCheck.ok && cCheck.ok,
    warnings
  };
}

/**
 * Build the OpenWrt stage-2 configuration for a device.
 *
 * There is no OpenWrt bootstrap here: it is not fetched, it is baked into the firmware image
 * (`docs/firmware-builds.md`), because a bootstrap that has to be downloaded cannot bring up the
 * network that would download it. So this returns the stage-2 script only.
 */
export function buildOpenWrt(device, model, settings, extras = {}) {
  const ctx = buildContext(device, model, settings, extras);
  const text = openwrtConfiguration(ctx);
  const check = checkOpenWrtScript(text, ctx);
  const warnings = [...new Set([...(check.warnings || []), ...(ctx.plan.warnings || [])])];
  if (ctx.overlay && ctx.overlay.kind === 'none' && ctx.overlay.reason) warnings.push(ctx.overlay.reason);
  return {
    platform: 'openwrt',
    schema: SCHEMA,
    configuration: { text, ok: check.ok, errors: check.errors, warnings: check.warnings },
    overlay: ctx.overlay ? { kind: ctx.overlay.kind, address: ctx.overlay.address || null } : { kind: 'none' },
    plan: { wan: ctx.plan.wan, lan: ctx.plan.lan, bridge: ctx.plan.bridge, source: ctx.plan.source },
    wireless: ctx.wireless,
    lan: { address: ctx.settings.lanAddress, dns: ctx.settings.dnsServers, source: ctx.lanSource },
    ok: check.ok,
    warnings
  };
}

/** Build for whichever platform the device is, so callers stop hard-coding RouterOS. */
export function buildForDevice(device, model, settings, extras = {}) {
  const platform = String(device.platform || 'routeros').toLowerCase();
  if (platform === 'openwrt') return buildOpenWrt(device, model, settings, extras);
  return buildRouterOS(device, model, settings, extras);
}
