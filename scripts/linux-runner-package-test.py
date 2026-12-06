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

ROOT = pathlib.Path(__file__).resolve().parents[1]
# RFC 8032 test vector. These are public test values.
SEED = base64.b64encode(bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))
PUBLIC = bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
LINUX = ("x86_64-linux", "aarch64-linux")
BINARIES = ("farcooler", "farcoolerd", "farcooler-lfs-filter", "farcooler-tunnel")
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
    for name in ("package-linux-runner.sh", "sign-runner-manifest.mjs"):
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

    def run(out, key=SEED):
        return subprocess.run(["/bin/bash", str(scripts / "package-linux-runner.sh"), str(linux), str(temp / out)],
                              env=dict(os.environ, CANARY_SPARKLE_KEY=key.decode()),
                              capture_output=True, text=True)

    # Every archive, whole, or nothing.
    (linux / "farcooler-0.0.0-aarch64-linux.tar.gz").unlink()
    cmd = run("missing")
    assert cmd.returncode != 0 and "aarch64-linux" in cmd.stderr, cmd
    tarball(linux, "aarch64-linux", BINARIES[:-1])
    cmd = run("partial")
    assert cmd.returncode != 0 and "farcooler-tunnel" in cmd.stderr, cmd
    assert not (temp / "partial/latest").exists(), cmd
    tarball(linux, "aarch64-linux")

    # A key that is not the pinned one signs nothing.
    cmd = run("wrongkey", base64.b64encode(bytes(32)))
    assert cmd.returncode != 0 and not (temp / "wrongkey/latest").exists(), cmd

    cmd = run("out")
    assert cmd.returncode == 0, cmd
    out = temp / "out"
    manifest = (out / "latest").read_bytes().split(SIGNATURE_START)[0].decode()
    rows = [line.split(" ") for line in manifest.splitlines()]
    assert [row[2] for row in rows] == list(LINUX), manifest
    for kind, channel, slug, build, digest in rows:
        assert (kind, channel, build) == ("runner-v1", "canary", "41"), manifest
        archive = out / slug / f"{build}-{digest}.tar.gz"
        assert hashlib.sha256(archive.read_bytes()).hexdigest() == digest, archive
        source = linux / f"farcooler-0.0.0-{slug}.tar.gz"
        assert archive.read_bytes() == source.read_bytes(), slug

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


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="linux-runner-package-test-") as temp:
        exercise(pathlib.Path(temp))
    print("PASS: Linux archives checked whole, one signed manifest, pinned key, signature verifies and covers every line")
