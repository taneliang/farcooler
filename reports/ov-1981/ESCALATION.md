# ov-1981: escalation, resolved by an amended acceptance

The escalation (Dec 19) said acceptance item 1, the pane on Android and the
iOS Simulator with screenshots, couldn't be met from Carson: no KVM for the
engine's user, no valid GH_TOKEN for `native.yml`'s Simulator job, and every
Mac and the Pixel offline on Tailscale.

The manager ruled on it (Dec 19, 07:48):

- Item 1 is met by react-native-web renders of the pane against a real
  runner. Item 2 is met by renders in both orientations from 744 px.
- The emulator isn't to be tried on Carson (ov-1963's never reached the app).
- Agents hold no GitHub token by design (ov-1943).
- The device screenshots go to a follow-up ticket.

Both runs were taken once more on the final code ([README.md](README.md),
"The test proof"). The follow-up closes the device half with one run per
platform and form:

    services/native/scripts/pane-device-shots.sh ios     <runner> reports/ov-1981/device/ios     tablet
    services/native/scripts/pane-device-shots.sh android <runner> reports/ov-1981/device/android tablet
    # and again with `phone` for the phone shot
