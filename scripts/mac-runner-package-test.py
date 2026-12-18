#!/usr/bin/env python3
"""Exercise the shipped bootstrap with an isolated home and a fixture signer."""

import base64
import hashlib
import json
import os
import pathlib
import platform
import re
import shutil
import subprocess
import tarfile
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
# RFC 8032 test vector. These are public test values.
SEED = base64.b64encode(bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))
PUBLIC = bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
SIGNER_PREFIX = "canary ssh-ed25519 "
SIGNATURE_START = b"-----BEGIN SSH SIGNATURE-----\n"


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def ssh_key(raw):
    return base64.b64encode(b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20" + raw).decode()


class FixtureFeed:
    def __init__(self, temp):
        self.arch = platform.machine()
        if subprocess.run(["/usr/sbin/sysctl", "-n", "hw.optional.arm64"],
                          capture_output=True, text=True).stdout.strip() == "1":
            self.arch = "arm64"
        self.directory = temp / "feed" / self.arch
        self.directory.mkdir(parents=True)
        self.latest = self.directory / "latest"
        self.manifest = temp / "manifest"
        self.signer = temp / "sign-manifest"
        run("/usr/bin/swiftc", str(ROOT / "scripts/sign-mac-runner-manifest.swift"), "-o", str(self.signer))
        bootstrap = (ROOT / "scripts/install-mac-runner.sh").read_text()
        expected = next(line.split()[1] for line in (ROOT / "scripts/mac-runner-public-keys.txt")
                        .read_text().splitlines() if line.startswith("canary "))
        production_signer = SIGNER_PREFIX + ssh_key(base64.b64decode(expected))
        assert production_signer in bootstrap, "the installer must pin the canary public key"
        self.installer = temp / "install-mac-runner.sh"
        self.installer.write_text(
            bootstrap.replace(production_signer, SIGNER_PREFIX + ssh_key(PUBLIC))
            .replace("https://updates.farcooler.com/canary/runner", self.directory.parent.as_uri())
            .replace("--proto '=https'", "--proto '=file'")
        )

    def sign(self, build, digest, channel="canary"):
        # Signed as the feed signs it now: with an expiry (ov-1952).
        return self.sign_manifest(f"runner-v1 {channel} {self.arch} {build} {digest}\nexpires {int(time.time()) + 86400}\n")

    def sign_manifest(self, text):
        self.manifest.write_text(text)
        return run(str(self.signer), str(self.manifest), base64.b64encode(PUBLIC).decode(), input=SEED,
                   capture_output=True).stdout

    def publish(self, build, cli, daemon, lfs_filter):
        archive = self.directory / "runner.tar.gz"
        with tarfile.open(archive, "w:gz") as tar:
            for path, name in (
                (cli, "farcooler-canary"),
                (daemon, "farcoolerd-canary"),
                (lfs_filter, "farcooler-lfs-filter"),
                (self.installer, "install-mac-runner.sh"),
            ):
                tar.add(path, arcname=name)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        archive = archive.rename(self.directory / f"{build}-{digest}.tar.gz")
        self.latest.write_bytes(self.sign(build, digest))
        return archive, digest


class Packaging:
    """scripts/package-mac-runner.sh itself, run from a copy of the tree that
    holds the fixture signing key and a fixed build number."""

    def __init__(self, temp, feed, binary):
        self.root = temp / "tree"
        scripts = self.root / "scripts"
        scripts.mkdir(parents=True)
        for name in ("package-mac-runner.sh", "merge-runner-manifest.sh", "sign-mac-runner-manifest.swift"):
            shutil.copy(ROOT / "scripts" / name, scripts / name)
        shutil.copy(feed.installer, scripts / "install-mac-runner.sh")
        (scripts / "install-mac-runner.sh").chmod(0o755)
        (scripts / "mac-runner-public-keys.txt").write_text(f"canary {base64.b64encode(PUBLIC).decode()}\n")
        (scripts / "version.sh").write_text("#!/bin/sh\necho 41\n")
        (scripts / "version.sh").chmod(0o755)
        self.script = scripts / "package-mac-runner.sh"
        self.bin = temp / "bin"
        self.bin.mkdir()
        for name in ("farcooler", "farcoolerd", "farcooler-lfs-filter"):
            shutil.copy(binary, self.bin / name)
        self.temp = temp
        # What the Linux job published last: its lines, which must survive.
        self.linux_lines = "".join(f"runner-v1 canary {slug} 40 {'c' * 64}\n"
                                   for slug in ("x86_64-linux", "aarch64-linux"))
        self.live = temp / "live"
        self.live.write_bytes(feed.sign_manifest(f"runner-v1 canary {feed.arch} 40 {'d' * 64}\n" + self.linux_lines))

    def run(self, out):
        return subprocess.run(["/bin/bash", str(self.script), str(self.bin), str(self.live), str(self.temp / out)],
                              env=dict(os.environ, CANARY_SPARKLE_KEY=SEED.decode()),
                              capture_output=True, text=True)


def package(temp, feed, binary):
    """The packaging script's output, published into the fixture feed."""
    packaging = Packaging(temp, feed, binary)
    # With the shipped Developer ID requirement, codesign has to read it and
    # then refuse these ad-hoc binaries. Text it can't parse (ov-1544: no
    # leading "=", so it was taken for a file path) says something else.
    refused = packaging.run("refused")
    assert refused.returncode != 0, refused
    assert "code failed to satisfy specified code requirement" in refused.stderr, refused
    assert not (temp / "refused/latest").exists(), refused

    # No test can hold a Developer ID, so the rest of the script runs with a
    # requirement these binaries do meet.
    text, count = re.subn(r"(?m)^requirement=.*$", """requirement='=identifier "farcooler-fixture"'""",
                          packaging.script.read_text())
    assert count == 1, "the packaging script must name its requirement on one line"
    packaging.script.write_text(text)

    # A live manifest already at a newer build (another commit's job got there
    # first) is never replaced by this older one: nothing is written.
    real_live = packaging.live.read_bytes()
    packaging.live.write_bytes(feed.sign_manifest(f"runner-v1 canary {feed.arch} 99 {'d' * 64}\n" + packaging.linux_lines))
    newer = packaging.run("newer")
    assert newer.returncode != 0 and "newer build" in newer.stderr, newer
    assert not (temp / "newer/latest").exists(), newer
    packaging.live.write_bytes(real_live)

    cmd = packaging.run("out")
    assert cmd.returncode == 0, cmd
    out = temp / "out"
    manifest = (out / "latest").read_bytes().split(SIGNATURE_START)[0].decode()
    lines = manifest.splitlines()
    assert lines[-1].startswith("expires "), manifest
    rows = [line.split(" ") for line in lines[:-1]]
    # One object: the Mac line is replaced, the Linux lines are kept as they were.
    assert [row[2] for row in rows] == [*("x86_64-linux", "aarch64-linux"), feed.arch], manifest
    assert manifest.startswith(packaging.linux_lines), manifest
    digests = {}
    for kind, channel, platform_name, build, digest in rows[2:]:
        assert (kind, channel, build) == ("runner-v1", "canary", "41"), manifest
        archive = out / platform_name / f"{build}-{digest}.tar.gz"
        assert hashlib.sha256(archive.read_bytes()).hexdigest() == digest, archive
        digests[platform_name] = digest
    shutil.copytree(out, feed.directory.parent, dirs_exist_ok=True)
    (feed.directory.parent / "latest").rename(feed.latest)
    return manifest, feed.directory / f"41-{digests[feed.arch]}.tar.gz", digests[feed.arch]


def exercise(temp):
    archive_files = temp / "files"
    archive_files.mkdir()
    source = archive_files / "activate.c"
    source.write_text('#include <stdio.h>\nint main(void) { puts("verified payload activated"); }\n')
    cli = archive_files / "farcooler-canary"
    run("/usr/bin/cc", str(source), "-o", str(cli))
    run("/usr/bin/codesign", "-f", "-s", "-", "-i", "farcooler-fixture", str(cli))
    feed = FixtureFeed(temp)
    manifest, archive, digest = package(temp, feed, cli)
    home = temp / "home"
    bin_dir = home / ".local/bin"
    bin_dir.mkdir(parents=True)
    (bin_dir / "tmux").symlink_to("/usr/bin/true")
    env = dict(os.environ, HOME=str(home))
    env.pop("FARCOOLER_HOME", None)

    def install(okay, message):
        cmd = subprocess.run(["/bin/bash", str(feed.installer)], env=env, capture_output=True, text=True)
        assert (cmd.returncode == 0) == okay, cmd
        assert message in cmd.stdout + cmd.stderr, cmd
        assert ("verified payload activated" in cmd.stdout) == okay, cmd

    latest = feed.latest
    original = latest.read_bytes()
    latest.write_bytes(original.replace(b" 41 ", b" 42 ", 1))
    install(False, "manifest signature failed")
    # Signed, but with no line for this Mac, or with two.
    mine = next(line for line in manifest.splitlines(True) if f" {feed.arch} " in line)
    latest.write_bytes(feed.sign_manifest(manifest.replace(mine, "")))
    install(False, "does not describe a canary build")
    latest.write_bytes(feed.sign_manifest(manifest + mine))
    install(False, "does not describe a canary build")
    latest.write_bytes(feed.sign(41, digest, "stable"))
    install(False, "does not describe a canary build")
    latest.write_bytes(original)
    payload = archive.read_bytes()
    archive.write_bytes(payload + b"tampered")
    install(False, "archive checksum failed")
    archive.write_bytes(payload)
    install(True, "verified payload activated")
    current = home / ".local/share/farcooler-runner-canary/current"
    current.symlink_to("releases/40-fixture")
    cmd = run("/bin/bash", str(feed.installer), "--report-json", env=env, capture_output=True, text=True)
    assert json.loads(cmd.stdout) == {
        "result": "updated",
        "installed": {"build": "40", "channel": "canary"},
        "latest": {"build": "41"},
    }, cmd
    assert "verified payload activated" in cmd.stderr, cmd
    current.unlink()
    current.symlink_to("releases/42-fixture")
    install(False, "older than the installed runner")

    # Version checks only the signed index. It can report a stale feed without
    # downloading, checking for tmux or starting a replacement runner.
    archive.unlink()
    (bin_dir / "tmux").unlink()
    version = ["/bin/bash", str(feed.installer), "--report-json", "--version"]
    cmd = run(*version, env=env, capture_output=True, text=True)
    assert json.loads(cmd.stdout) == {
        "installed": {"build": "42", "channel": "canary"},
        "latest": {"build": "41"},
        "updateWaiting": False,
    }, cmd
    latest.write_bytes(original.replace(b" 41 ", b" 43 ", 1))
    cmd = subprocess.run(version, env=env, capture_output=True, text=True)
    assert cmd.returncode and "manifest signature failed" in cmd.stderr, cmd


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="mac-runner-package-test-") as temp:
        exercise(pathlib.Path(temp))
    print("PASS: packaging, Developer ID requirement, signed manifest, channel, archive digest, version, activation and downgrade refusal")
