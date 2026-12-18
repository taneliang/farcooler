#!/usr/bin/env python3
"""Package the Linux runner feed with a fixture key and check what clients check.

Runs on Linux and macOS: the packaging needs no Swift and no Mac.
"""

import base64
import hashlib
import io
import os
import pathlib
import shutil
import subprocess
import tarfile
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
# RFC 8032 test vector. These are public test values.
SEED = base64.b64encode(bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))
PUBLIC = bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
LINUX = ("x86_64-linux", "aarch64-linux")
BINARIES = ("farcooler", "farcoolerd", "farcooler-lfs-filter")
SIGNATURE_START = b"-----BEGIN SSH SIGNATURE-----\n"


def ssh_key(raw):
    return base64.b64encode(b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20" + raw).decode()


def tarball(directory, slug, names=BINARIES):
    path = directory / f"farcooler-0.0.0-{slug}.tar.gz"
    with tarfile.open(path, "w:gz") as tar:
        for name in names:
            info = tarfile.TarInfo(f"{slug}/{name}")
            payload = f"fixture {slug} {name}\n".encode()
            info.size, info.mode = len(payload), 0o755
            tar.addfile(info, io.BytesIO(payload))
    return path


def exercise(temp):
    scripts = temp / "tree/scripts"
    scripts.mkdir(parents=True)
    for name in ("package-linux-runner.sh", "merge-runner-manifest.sh", "sign-runner-manifest.mjs"):
        shutil.copy(ROOT / "scripts" / name, scripts / name)
    bootstrap = (ROOT / "scripts/install-mac-runner.sh").read_text()
    expected = next(line.split()[1] for line in (ROOT / "scripts/mac-runner-public-keys.txt")
                    .read_text().splitlines() if line.startswith("canary "))
    production = "canary ssh-ed25519 " + ssh_key(base64.b64decode(expected))
    assert production in bootstrap, "the installer must pin the canary public key"
    (scripts / "install-mac-runner.sh").write_text(
        bootstrap.replace(production, "canary ssh-ed25519 " + ssh_key(PUBLIC)))
    (scripts / "mac-runner-public-keys.txt").write_text(f"canary {base64.b64encode(PUBLIC).decode()}\n")
    (scripts / "version.sh").write_text("#!/bin/sh\necho 41\n")
    (scripts / "version.sh").chmod(0o755)
    linux = temp / "linux"
    linux.mkdir()
    for slug in LINUX:
        tarball(linux, slug)

    def sign(manifest, key=SEED):
        (temp / "to-sign").write_text(manifest)
        return subprocess.run(["node", str(scripts / "sign-runner-manifest.mjs"), str(temp / "to-sign"),
                               base64.b64encode(PUBLIC).decode()],
                              input=key, capture_output=True, check=True).stdout

    # What the Mac job published last: its line, plus stale Linux lines.
    mac_line = "runner-v1 canary arm64 40 " + "a" * 64 + "\n"
    stale = "".join(f"runner-v1 canary {slug} 40 {'b' * 64}\n" for slug in LINUX)
    live = temp / "live"
    live.write_bytes(sign(mac_line + stale + "expires 1000000000\n"))

    def run(out, key=SEED, index=live):
        return subprocess.run(["/bin/bash", str(scripts / "package-linux-runner.sh"), str(linux), str(index),
                               str(temp / out)],
                              env=dict(os.environ, CANARY_SPARKLE_KEY=key.decode()),
                              capture_output=True, text=True)

    # Every archive, whole, or nothing.
    (linux / "farcooler-0.0.0-aarch64-linux.tar.gz").unlink()
    cmd = run("missing")
    assert cmd.returncode != 0 and "aarch64-linux" in cmd.stderr, cmd
    tarball(linux, "aarch64-linux", BINARIES[:-1])
    cmd = run("partial")
    assert cmd.returncode != 0 and "farcooler-lfs-filter" in cmd.stderr, cmd
    assert not (temp / "partial/latest").exists(), cmd
    tarball(linux, "aarch64-linux")

    # A key that is not the pinned one signs nothing.
    cmd = run("wrongkey", base64.b64encode(bytes(32)))
    assert cmd.returncode != 0 and not (temp / "wrongkey/latest").exists(), cmd

    cmd = run("out")
    assert cmd.returncode == 0, cmd
    out = temp / "out"
    manifest = (out / "latest").read_bytes().split(SIGNATURE_START)[0].decode()
    lines = manifest.splitlines()
    # The stale expiry is replaced by one fresh line, last (ov-1952).
    assert [line.split(" ")[0] for line in lines].count("expires") == 1 and lines[-1].startswith("expires "), manifest
    assert 59 * 86400 < int(lines[-1].split(" ")[1]) - time.time() <= 60 * 86400 + 5, manifest
    rows = [line.split(" ") for line in lines[:-1]]
    # One object: the Mac line survives byte for byte, the Linux lines are new.
    assert manifest.startswith(mac_line), manifest
    assert [row[2] for row in rows] == ["arm64", *LINUX], manifest
    assert stale not in manifest, manifest
    for kind, channel, slug, build, digest in rows[1:]:
        assert (kind, channel, build) == ("runner-v1", "canary", "41"), manifest
        archive = out / slug / f"{build}-{digest}.tar.gz"
        assert hashlib.sha256(archive.read_bytes()).hexdigest() == digest, archive
        source = linux / f"farcooler-0.0.0-{slug}.tar.gz"
        assert archive.read_bytes() == source.read_bytes(), slug

    # A live object that is missing, unsigned, edited, or signed by another key
    # is never merged into: nothing is written.
    tampered = temp / "tampered"
    tampered.write_bytes(live.read_bytes().replace(b" 40 ", b" 99 ", 1))
    unsigned = temp / "unsigned"
    unsigned.write_text(mac_line + stale)
    # Validly signed, but by a key the installer does not pin.
    stranger = temp / "stranger"
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(stranger)], check=True)
    (temp / "stranger-body").write_text(mac_line + stale)
    subprocess.run(["ssh-keygen", "-Y", "sign", "-n", "runner@farcooler.com", "-f", str(stranger),
                    str(temp / "stranger-body")], check=True, capture_output=True)
    other = temp / "other"
    other.write_bytes((temp / "stranger-body").read_bytes() + (temp / "stranger-body.sig").read_bytes())
    for name, index in (("tampered", tampered), ("unsigned", unsigned), ("absent", temp / "nothing"), ("stranger", other)):
        cmd = run("refuse-" + name, index=index)
        assert cmd.returncode != 0 and not (temp / f"refuse-{name}/latest").exists(), (name, cmd)
        assert "live runner manifest" in cmd.stderr, (name, cmd)

    # The system verifier rejects a changed line and accepts the real one.
    allowed = temp / "allowed"
    allowed.write_text("canary ssh-ed25519 " + ssh_key(PUBLIC) + "\n")
    latest = (out / "latest").read_bytes()
    body, _, tail = latest.partition(SIGNATURE_START)
    (temp / "sig").write_bytes(SIGNATURE_START + tail)

    def verify(text):
        return subprocess.run(["ssh-keygen", "-Y", "verify", "-I", "canary", "-n", "runner@farcooler.com",
                               "-f", str(allowed), "-s", str(temp / "sig")], input=text, capture_output=True)

    assert verify(body).returncode == 0
    assert verify(body.replace(b" 41 ", b" 42 ", 1)).returncode != 0


def installer_expiry(temp):
    """Both installers refuse a manifest with no expiry, an old one, or two (ov-1952)."""
    for name in ("install-linux-runner.sh", "install-mac-runner.sh"):
        text = (ROOT / "scripts" / name).read_text().splitlines()
        start = next(i for i, line in enumerate(text) if line.startswith('expires="$('))
        end = next(i for i in range(start, len(text)) if text[i] == "fi")
        check = "\n".join(text[start:end + 1])
        stage = temp / ("stage-" + name)
        stage.mkdir()

        def runs(manifest):
            (stage / "manifest").write_text(manifest)
            return subprocess.run(["/bin/bash", "-c", f'stage="{stage}"\n{check}\necho passed'],
                                  capture_output=True, text=True)

        line = "runner-v1 canary x86_64-linux 41 " + "a" * 64 + "\n"
        now = int(time.time())
        assert runs(line + f"expires {now + 86400}\n").stdout == "passed\n", name
        for label, manifest in (("none", line), ("past", line + f"expires {now - 5}\n"),
                                ("twice", line + f"expires {now + 99}\nexpires {now + 999}\n"),
                                ("junk", line + "expires soon\n"), ("signless", line + f"expires -{now}\n")):
            cmd = runs(manifest)
            assert cmd.stdout == "" and "expiry" in cmd.stderr, (name, label, cmd)
        # A tool of the same name on PATH never stands in (the Linux installer names its tools absolutely).
    linux = (ROOT / "scripts/install-linux-runner.sh").read_text()
    for tool in ("curl", "ssh-keygen", "sha256sum", "tar"):
        assert f"/usr/bin/{tool}" in linux, tool
    assert "export PATH=\"/usr/bin:/bin:/usr/sbin:/sbin\"" in linux


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="linux-runner-package-test-") as temp:
        exercise(pathlib.Path(temp))
        installer_expiry(pathlib.Path(temp))
    print("PASS: Linux archives checked whole, one signed manifest, pinned key, signature verifies and covers every line")
