# ov-1573 · Revoking the devices the native apps installed

## How an app device is told apart from a web device

**On a runner** (`authorized_keys`). The file records no device kind, only a key and a client id. The one reliable difference is the key type:

| Line | Key | How the code says so |
| --- | --- | --- |
| Web device | `sk-ecdsa-sha2-nistp256@openssh.com`, application = this channel's app host | `farcooler_fence::passkey_point(entry).is_some()` (`crates/fence/src/passkey.rs`) |
| Phone app | ed25519, a Far Cooler line | not a passkey, not foreign |
| Mac app | two ed25519 lines under one client id: the restricted Far Cooler line and the plain `shell_access` line (ssh, git, Zed) | same |
| Hand-added key | anything with no client id | `foreign`, never listed and never touched |

The wire list did not carry this, so `EnrolledClient.passkey` (tag 10) is new and set in `crates/daemon/src/wire.rs`. **Caveat:** a runner cannot tell a phone or Mac app's ed25519 key from one a person enrolled by hand with `client enroll`. Both read as "app device". That is why the command names each device and asks first.

**In the account** (relay, `services/relay/src/account-web.ts`). `device_keys` rows get `kind`: `browser` if Key A starts with `sk-`, `mac` if there is a second key, otherwise `phone`. The `devices` table (push installs, `platform` `apns` or `fcm`) holds only app installs, shown as `kind` `apple` or `android`. `web_push` holds browsers' notices and is not an app.

## What was built

- **Runner:** `farcooler client apps` lists the app devices. `farcooler client apps --revoke` names each device (label, client id, one key or two with shell access), says how many web devices stay, asks `[y/N]` (or `--yes`), then runs `client.revoke` for each. It **refuses** when no web device is enrolled, since removing the apps would leave nothing to sign in with. It never revokes a passkey line or a foreign line. Tests: `crates/cli/src/clients.rs` (`app_devices_are_told_apart_from_web_devices`, `revoking_apps_refuses_when_no_web_device_remains`).
- **Account:** the web Account sheet already lists and removes devices and installs, one passkey touch each, with a confirmation naming the row. Added: an app device row (`mac`, `phone`) loses its Remove button while no confirmed browser is on the account. Test: `an_app_device_stays_while_no_confirmed_browser_is_left` in `crates/client/src/account_view.rs`. Removing the app installs (Notifications section) and app devices stays row by row; no relay change, no deploy.

A bulk account revoke from a terminal is not built: the CLI holds no account session, and the relay requires a signed passkey touch for each change.

## For the owner: this Mac's runner

Nothing was run against the live runner. In your own terminal:

```
farcooler-canary client apps            # read-only: names what would go
farcooler-canary client apps --revoke   # names each device, asks, then removes
```

It removes every Far Cooler line on this runner that is not a browser passkey: the Mac app's two keys (so its ssh, git and Zed access to this runner too), and any phone key. Shells those devices already have open stay open. Run the list first. If it names a device you still use, revoke the others by hand with `client revoke <client-id>`.

Then in the web app's Account sheet, remove the old app devices and the app installs (Notifications), so the account stops trusting and notifying them.
