# Onboarding a unit: one command

A router joins the platform with one line, run on the router:

```sh
wget -qO- 'https://management.geekitek.com/enroll.sh?token=<PROVISION_TOKEN>' | sh
```

`wdg`/`wget` on these units is `uclient-fetch`; if `wget` is a link to busybox it also works.
On a unit with only uclient-fetch, use the explicit form:

```sh
uclient-fetch -q -O - 'https://management.geekitek.com/enroll.sh?token=<TOKEN>' | sh
```

## What it does, in order

1. **Board identity.** Derives the serial from `/dev/mmcblk0p3` by pattern (`GL-[0-9A-Za-z]{6,}`),
   with the LAN MAC as fallback — the *same* derivation the ROM bootstrap uses. Two different ids
   for one router would mean two inventory rows and two overlay addresses.
2. **Modem identity.** Reads the modem with `gl_modem`: IMEI (`AT+GSN`), ICCID (`AT+QCCID`),
   service number (`AT+CNUM`), IMSI (`AT+CIMI`), carrier and modem model, plus the GL firmware
   version. A missing modem does not stop enrollment. The platform stores whatever matches; it
   does not blank a value the modem failed to report this time.
3. **Password.** If the device has no admin password, the platform default
   (`prov_admin_password`) is recorded on it. Stage 2 sets that password on the router after the
   flash. The password is not sent to the script, and it is not in the response or the email.
4. **Enroll.** `POST /provision/onboard` — creates the inventory device, allocates a WireGuard
   address, generates a keypair, adds the peer to the hub. With no name given, the device is
   named `Spark <id>` (Spark 81, Spark 82, …). The customer name is set later, when the unit is
   assigned. A re-run never renames. The script sends `platform=openwrt`; without that, an unset
   platform is treated as RouterOS and the unit would be handed the wrong configuration.
5. **Image, only if this is stock firmware.** If `/etc/netinv/fetch.sh` is missing, the script
   downloads `POST /provision/firmware` (token in the body), checks the sha256 from the enroll
   response, runs `sysupgrade -T`, then `sysupgrade -n`. The SSH session drops. After reboot the
   baked bootstrap fetches the configuration on its own. A unit that already has our bootstrap
   is not re-flashed; it clears `/etc/netinv/done` and runs `fetch.sh` instead.
6. **Report.** The platform emails success or failure; the unit prints the enroll response,
   including the Spark name, before a stock unit flashes.

## Why the server does not push firmware

A failed flash at a customer's house is not recoverable remotely — it needs a truck roll. The
server never invokes sysupgrade. The flash above only happens because a person is in a root SSH
session on a stock unit and ran this command. `fleet_image_tag` (for example `v11`) selects
`/mnt/netinv-data/firmware/netinv-<tag>.bin` on the management server. `fleet_image_file`
overrides that path. If neither points at a real file, a stock unit enrolls and then stops,
rather than flashing something it did not check.

## Honesty rules this enforces

These exist because each one has already gone wrong once:

- **A partial result is not success.** Every step reports itself; the run fails if any step does.
- **The hub sync is its own step.** A key that exists only in the database is a device the hub has
  never heard of, and it looks identical to a working one from the UI.
- **Email status is returned.** An empty recipient, a failed send and a successful send used to be
  indistinguishable. Now `email_status` says which.
- **Idempotent by serial.** Re-running after a timeout must not create a second device or burn a
  second address. A technician retrying is the normal case.
- **Address conflicts are refused, not stolen.** Including against staff peers and the hub itself.

## Settings

| Key | Purpose |
|---|---|
| `provision_token` | Auth for both `/enroll.sh` and `/provision/onboard` |
| `onboard_notify_email` | Who gets the result notice (falls back to `mail_from`) |
| `fleet_image_tag` | The image units should be running, e.g. `v6` |
| `wg_subnet` | Must be planned before onboarding can allocate an address |

Mail goes through `sendMailBest` (Google service-account impersonation, SMTP fallback), not
`mailSafe`, which is SMTP-only and silently does nothing here.

## Staff path

Same handler, session-authenticated:

```
POST /api/onboard   { "serial": "GL-...", "model": "...", "mac": "...", "name": "..." }
```
