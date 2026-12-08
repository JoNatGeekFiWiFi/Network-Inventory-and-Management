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

1. **Identity.** Derives the serial from `/dev/mmcblk0p3` by pattern (`GL-[0-9A-Za-z]{6,}`), with
   the LAN MAC as fallback — the *same* derivation the ROM bootstrap uses. Two different ids for
   one router would mean two inventory rows and two overlay addresses.
2. **Enroll.** `POST /provision/onboard` — creates the inventory device, allocates a WireGuard
   address, generates a keypair, adds the peer to the hub.
3. **Apply.** Clears `/etc/netinv/done`, then runs `/etc/netinv/fetch.sh` to fetch and apply the
   generated configuration. Order matters: fetching before enrolling gets a 404 with nothing to
   retry with.
4. **Report.** The platform emails success or failure; the unit prints its overlay address.

## Why firmware is not pushed

Deliberately out of band. A failed flash at a customer's house is not recoverable remotely — it
needs a truck roll. The endpoint reports which image a unit *should* be on (`fleet_image_tag`)
so a mismatch is visible, and stops there. Re-imaging is `docs/firmware-builds.md`.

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
