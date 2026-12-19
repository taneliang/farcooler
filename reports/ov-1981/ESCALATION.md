# ov-1981: escalated, not sent back again

Acceptance item 1 (the pane on Android and the iOS Simulator against a real
runner, with screenshots) can't be met from Carson. Item 2 on a real device
waits on the same thing. The second sendback (Dec 19) said a third one
shouldn't be filed without device shots or an amended acceptance, and that
the environment blocker should be escalated instead. This is that escalation.

## What was checked, Dec 19, third time

- `/dev/kvm` is `root:kvm` 0660. The engine's user (`e-liang`) isn't in `kvm`,
  and `sudo -n` needs a password. No `adb`, no Android SDK, no adb server.
- `gh auth status`: "The token in GH_TOKEN is invalid", so `native.yml`'s
  macOS Simulator job can't be dispatched.
- Tailscale: every Mac (`cosmo`, offline 6 days; `e-liangs-macbook-air`,
  offline 12 days) and the phone (`e-liangs-pixel`, offline 6 days) are
  offline. `~/.ssh/config` names only `blog`, which isn't a Mac.

The pane code is done and was read as sound in the sendback. Only the
proof is missing.

## The owner needs to do one of these

1. **iOS:** set a valid `GH_TOKEN` for the engine. A workflow_dispatch of
   `native.yml` on `ov-1981-native-orchestrator` then runs the Simulator job.
   Or bring `cosmo` back online.
2. **Android:** run `sudo usermod -aG kvm e-liang` on Carson. Then start a new
   login session and install the Android SDK and emulator. Or bring
   `e-liangs-pixel` online with adb over Tailscale.
3. **Or amend the acceptance** so the react-native-web renders in
   [shots/](shots/) and the Node walk in [runner-walk.json](runner-walk.json)
   count as the proof.

Once 1 and 2 are done, one run per platform closes the ticket:

    services/native/scripts/pane-device-shots.sh ios     <runner> reports/ov-1981/device/ios     tablet
    services/native/scripts/pane-device-shots.sh android <runner> reports/ov-1981/device/android tablet
    # and again with `phone` for the phone shot

That gives 744 upright, 1133 landscape and phone, which covers item 2 on a
device too.
