#!/bin/bash
# The Linux standalone runner on a real Ubuntu with real systemd (ov-1659): no
# stubbed systemctl, a fresh account, a real login and logout.
#
#   scripts/linux-runner-systemd-test.sh BIN_DIR
#
# BIN_DIR holds a canary-channel farcooler, farcoolerd and farcooler-lfs-filter.
# Needs passwordless sudo, and changes the machine: it adds the account
# `fcrunner`, and stops sshd until the last step, which pushes over it. Run it on a CI runner or a scratch VM,
# never on a computer someone uses.
#
# The feed is a fixture: the shipped installer with its pinned key, feed URL and
# protocol swapped for a test signer's and a file:// copy, the way
# mac-runner-package-test.py tests the Mac one. Everything else is what a person
# runs. sshd is stopped while installing and updating, so both are shown to need
# none (ov-1715); the login session to sign out of comes from PAM. At the end
# sshd is started and the installed unit's daemon pushes over it with the
# account's agent (linux-runner-push-test.sh, ov-1716).
set -euo pipefail

bin="$(cd "$1" && pwd)"
root="$(cd "$(dirname "$0")/.." && pwd)"
user=fcrunner
work="$(mktemp -d)"
chmod 755 "$work"
case "$(uname -m)" in
    x86_64) platform=x86_64-linux ;;
    aarch64|arm64) platform=aarch64-linux ;;
esac
step() { printf '\n==> %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }

# --- no sshd: stopped until the push at the end, put back as it was on the way out ---
ssh_units=()
for u in ssh.socket ssh.service; do
    if systemctl is-active --quiet "$u"; then ssh_units+=("$u"); fi
done
started_sshd=
restore_sshd() {
    [[ -z "$started_sshd" ]] || sudo systemctl stop ssh.service || echo "could not stop sshd" >&2
    [[ ${#ssh_units[@]} == 0 ]] || sudo systemctl start "${ssh_units[@]}" || echo "could not restart sshd" >&2
}
trap restore_sshd EXIT
[[ ${#ssh_units[@]} == 0 ]] || sudo systemctl stop "${ssh_units[@]}"
no_sshd() {
    ! systemctl is-active --quiet ssh.socket && ! systemctl is-active --quiet ssh.service \
        || fail "sshd is running"
    [[ -z "$(ss -Hltn 'sport = :22')" ]] || fail "something listens on port 22: $(ss -Hltn 'sport = :22')"
}
no_sshd

# --- the account: fresh, no lingering, reached by a login like a person's ---
if id "$user" >/dev/null 2>&1; then
    fail "$user exists already; run this on a fresh machine"
fi
sudo useradd --create-home --shell /bin/bash "$user"
uid="$(id -u "$user")"
home="$(getent passwd "$user" | cut -d: -f6)"
# One call is one login session, ended when the call returns: PAM and logind, as
# a console login gets them.
login() {
    sudo systemd-run --quiet --pipe --wait --collect --property=User="$user" \
        --property=PAMName=login --property=WorkingDirectory="$home" /bin/bash -lc '"$@"' bash "$@"
}
# A command as the account with no login session, as a cron job or a phone's
# request would reach it: sudo starts no session here.
as_user() {
    (cd / && sudo -u "$user" env -i HOME="$home" USER="$user" PATH=/usr/bin:/bin \
        XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" "$@")
}
sessions() { loginctl list-sessions --no-legend | awk -v u="$user" '$3 == u' | wc -l; }
wait_logged_out() {
    for _ in $(seq 60); do [[ "$(sessions)" == 0 ]] && return 0; sleep 0.5; done
    fail "$user still has a session: $(loginctl list-sessions --no-legend)"
}
unit=farcooler-canary.service
main_pid() { as_user systemctl --user show --property=MainPID --value "$unit"; }
lingering() { loginctl show-user "$user" --property=Linger --value 2>/dev/null || echo no; }
[[ "$(lingering)" == no ]] || fail "a fresh account already lingers"

# --- the fixture feed ---
ssh-keygen -q -t ed25519 -N '' -C signer -f "$work/signer"
pin="canary $(cut -d' ' -f1,2 "$work/signer.pub")"
shipped="$(grep -o "canary ssh-ed25519 [A-Za-z0-9+/=]*" "$root/scripts/install-linux-runner.sh")"
[[ -n "$shipped" ]] || fail "the installer pins no canary key"
sed -e "s#$shipped#$pin#" -e "s#https://updates.farcooler.com/canary/runner#file://$work/feed#" \
    -e "s#--proto '=https'#--proto '=file'#" "$root/scripts/install-linux-runner.sh" > "$work/install-linux-runner.sh"
grep -q "$pin" "$work/install-linux-runner.sh" || fail "the fixture key did not replace the pin"
mkdir -p "$work/feed/$platform" "$work/feed/arm64"

# publish BUILD [DAEMON]: an archive laid out as linux-binaries.yml lays it out,
# its manifest line, and the signed index.
publish() {
    local build="$1" daemon="${2:-$bin/farcoolerd}" pkg="$work/pkg-$1"
    mkdir -p "$pkg/$platform"
    cp "$bin/farcooler" "$bin/farcooler-lfs-filter" "$pkg/$platform/"
    cp "$daemon" "$pkg/$platform/farcoolerd"
    tar -czf "$pkg/runner.tar.gz" -C "$pkg" "$platform"
    local sum; sum="$(sha256sum "$pkg/runner.tar.gz" | cut -d' ' -f1)"
    cp "$pkg/runner.tar.gz" "$work/feed/$platform/$build-$sum.tar.gz"
    printf 'runner-v1 canary arm64 %s %s\nrunner-v1 canary %s %s %s\nexpires %s\n' "$build" "$sum" "$platform" "$build" "$sum" "$(( $(date +%s) + 86400 ))" > "$pkg/manifest"
    rm -f "$pkg/manifest.sig"
    ssh-keygen -q -Y sign -f "$work/signer" -n runner@farcooler.com "$pkg/manifest" 2>/dev/null
    cat "$pkg/manifest" "$pkg/manifest.sig" > "$work/feed/arm64/latest"
    chmod -R a+rX "$work/feed"
    echo "$sum"
}

# --- install from a login session ---
step "Install build 1 from a login session"
publish 1 >/dev/null
# It is a session logind knows, or signing out below would show nothing.
login sh -c 'loginctl show-session "$XDG_SESSION_ID" --property=Name --value' | grep -qx "$user" \
    || fail "login() opens no logind session"
login bash "$work/install-linux-runner.sh"
[[ "$(as_user readlink "$home/.local/share/farcooler-runner-canary/current")" == releases/1-* ]] || fail "current is not build 1"
as_user systemctl --user is-active --quiet "$unit" || fail "$unit is not active"
as_user systemctl --user is-enabled --quiet "$unit" || fail "$unit is not enabled for boot"
first="$(main_pid)"
[[ "$first" != 0 ]] || fail "$unit has no main process"
[[ "$(sudo readlink "/proc/$first/exe")" == "$home/.local/share/farcooler-runner-canary/releases/1-"*/farcoolerd-canary ]] \
    || fail "the unit runs $(sudo readlink "/proc/$first/exe"), not build 1's daemon"
[[ "$(lingering)" == yes ]] || fail "the installer did not turn lingering on"
login "$home/.local/bin/farcooler-canary" status || fail "status from a login session"

step "Sign out: the runner keeps running and answers status"
wait_logged_out
# logind keeps a user's manager UserStopDelaySec (10s) past their last session,
# so a look any sooner would pass without lingering too.
sleep 15
[[ "$(main_pid)" == "$first" ]] || fail "the runner restarted or stopped at logout"
as_user "$home/.local/bin/farcooler-canary" status || fail "no status after logout"

# The check above can fail: without lingering, the same logout ends the runner.
step "Without lingering the same logout stops it (the check above can fail)"
sudo loginctl disable-linger "$user"
for _ in $(seq 40); do sudo kill -0 "$first" 2>/dev/null || break; sleep 0.5; done
if sudo kill -0 "$first" 2>/dev/null; then fail "the runner outlived its user manager"; fi
sudo loginctl enable-linger "$user"
for _ in $(seq 60); do as_user systemctl --user is-active --quiet "$unit" 2>/dev/null && break; sleep 0.5; done
as_user systemctl --user is-active --quiet "$unit" || fail "lingering did not bring the enabled unit back"
as_user "$home/.local/bin/farcooler-canary" status >/dev/null || fail "no status after lingering came back"
before="$(main_pid)"

# --- update through the CLI, which runs the installed build's own installer ---
installed_installer() { echo "$home/.local/share/farcooler-runner-canary/current/install-linux-runner.sh"; }
use_fixture_installer() { as_user cp "$work/install-linux-runner.sh" "$(installed_installer)"; }
sudo cmp -s "$root/scripts/install-linux-runner.sh" "$(installed_installer)" || fail "build 1 carries another installer"

step "runner update to build 2"
publish 2 >/dev/null
use_fixture_installer
as_user "$home/.local/bin/farcooler-canary" runner update
[[ "$(as_user readlink "$home/.local/share/farcooler-runner-canary/current")" == releases/2-* ]] || fail "current is not build 2"
after="$(main_pid)"
[[ "$after" != "$before" && "$after" != 0 ]] || fail "the unit was not restarted on build 2"
[[ "$(sudo readlink "/proc/$after/exe")" == *"/releases/2-"*/farcoolerd-canary ]] || fail "the unit does not run build 2"
as_user "$home/.local/bin/farcooler-canary" status >/dev/null || fail "no status on build 2"
as_user sh -c 'ls -d "$HOME"/.local/share/farcooler-runner-canary/releases/1-*' >/dev/null \
    || fail "build 1 was removed; panes may still use its CLI"

refused() {
    local why="$1"; shift
    use_fixture_installer
    if out="$(as_user "$home/.local/bin/farcooler-canary" runner update 2>&1)"; then fail "an update with $why went through"; fi
    grep -q "$1" <<< "$out" || fail "an update with $why said: $out"
    [[ "$(as_user readlink "$home/.local/share/farcooler-runner-canary/current")" == releases/2-* ]] || fail "$why moved current"
    [[ "$(main_pid)" == "$after" ]] || fail "$why restarted the runner"
}

step "A manifest signed by another key is refused"
publish 3 >/dev/null
ssh-keygen -q -t ed25519 -N '' -f "$work/stranger"
rm "$work/pkg-3/manifest.sig"
ssh-keygen -q -Y sign -f "$work/stranger" -n runner@farcooler.com "$work/pkg-3/manifest" 2>/dev/null
cat "$work/pkg-3/manifest" "$work/pkg-3/manifest.sig" > "$work/feed/arm64/latest"
refused "a stranger's signature" "signature failed verification"

step "A manifest changed after signing is refused"
publish 3 >/dev/null
sed -i '1s/^runner-v1 canary arm64 3/runner-v1 canary arm64 4/' "$work/feed/arm64/latest"
refused "an altered manifest" "signature failed verification"

step "An archive that is not the one signed for is refused"
sum="$(publish 3)"
printf 'x' >> "$work/feed/$platform/3-$sum.tar.gz"
refused "another archive" "checksum failed verification"

step "A build whose daemon never answers is rolled back"
printf '#!/bin/sh\nexit 1\n' > "$work/broken-daemon"
chmod 755 "$work/broken-daemon"
publish 4 "$work/broken-daemon" >/dev/null
use_fixture_installer
if out="$(as_user "$home/.local/bin/farcooler-canary" runner update 2>&1)"; then fail "a broken build was installed"; fi
grep -q "Previous release restored" <<< "$out" || fail "the broken build said: $out"
[[ "$(as_user readlink "$home/.local/share/farcooler-runner-canary/current")" == releases/2-* ]] || fail "the rollback left current elsewhere"
as_user systemctl --user is-active --quiet "$unit" || fail "the rollback left $unit stopped"
as_user "$home/.local/bin/farcooler-canary" status >/dev/null || fail "no status after the rollback"

step "A retired runner stays stopped, and undo brings it back"
cli="$home/.local/bin/farcooler-canary"
as_user "$cli" runner retire || fail "runner retire failed"
if as_user systemctl --user is-active --quiet "$unit"; then fail "a retired runner's unit is active"; fi
if as_user systemctl --user is-enabled --quiet "$unit"; then fail "a retired runner's unit starts at boot"; fi
if out="$(as_user "$cli" status 2>&1)"; then fail "a command started a retired runner"; fi
grep -q "This runner is retired" <<< "$out" || fail "a retired runner said: $out"
# Started by hand, the unit's daemon exits by itself and isn't restarted.
as_user systemctl --user start "$unit" || true
sleep 7
if as_user systemctl --user is-active --quiet "$unit"; then fail "the unit ran a retired runner"; fi
if out="$(as_user "$cli" runner update 2>&1)"; then fail "an update started a retired runner"; fi
# The feed's build 4 is the broken one, so a failure alone doesn't show the update was refused.
grep -q "This runner is retired" <<< "$out" || fail "an update of a retired runner said: $out"
as_user "$cli" runner retire --undo || fail "runner retire --undo failed"
as_user systemctl --user is-enabled --quiet "$unit" || fail "undo left $unit off at boot"
as_user "$cli" status >/dev/null || fail "no status after undo"
[[ "$(main_pid)" != 0 ]] || fail "undo did not start $unit"

no_sshd

# --- the installed unit's daemon pushes over ssh with the account's agent ---
step "Start sshd for the push"
started_sshd=1
sudo systemctl start ssh.service
cp "$root/scripts/linux-runner-push-test.sh" "$work/"
chmod a+rX "$work/linux-runner-push-test.sh"
as_user bash "$work/linux-runner-push-test.sh" "$home/.local/bin/farcooler-canary" || {
    echo "--- the unit's journal" >&2
    sudo journalctl --no-pager -n 100 "_SYSTEMD_USER_UNIT=$unit" >&2 || true
    echo "--- sshd's journal" >&2
    sudo journalctl --no-pager -n 40 -t sshd >&2 || true
    fail "the installed unit's daemon did not push"
}

echo
echo "The Linux standalone runner installs, survives logout, updates, refuses bad feeds and rolls back with no sshd, then pushes over ssh with the user's agent."
