#!/usr/bin/env python3
"""ov-1725: get CI's proven Linux test build onto a shard in seconds.

`pack` splits the extraction scripts/rust-shards.py proved into a few tar.zst
parts; the workflow adds the .debs the shards need beside them. `fetch` downloads
that artifact in parallel byte ranges (one stream took 15-223 s for 1 GB) and
unpacks the parts side by side while they are still arriving, then puts the
.debs' files in place. Shards run nextest on the unpacked tree with
--binaries-metadata, so nothing is extracted a second time.

  ci-test-bundle.py pack --from DIR --out DIR
  ci-test-bundle.py fetch --name ARTIFACT --into DIR

`fetch` reads GH_TOKEN, GITHUB_REPOSITORY and GITHUB_RUN_ID.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock
import urllib.error
import urllib.request
import zipfile

PARTS = 4
CHUNK = 16 * 1024 * 1024
STREAMS = 16
# A part that decompresses cleanly but never arrived would only show as a
# missing binary, so `pack` records how many parts there are.
MANIFEST = 'parts.json'


def say(started, what):
    print(f'{time.monotonic() - started:6.1f}s {what}', flush=True)


def split(files, parts=PARTS):
    """`files` as (name, size), spread so the parts unpack in about the same time."""
    groups = [[0, []] for _ in range(parts)]
    for name, size in sorted(files, key=lambda f: (-f[1], f[0])):
        group = min(groups, key=lambda g: g[0])
        group[0] += size
        group[1].append(name)
    return [names for _, names in groups if names]


def pack(source, out, parts=PARTS):
    source = source.resolve()
    out.mkdir(parents=True, exist_ok=True)
    # Symlinks go in as links: tar does not follow them.
    files = [(str(p.relative_to(source)), p.lstat().st_size)
             for p in source.rglob('*') if p.is_symlink() or not p.is_dir()]
    if not files:
        raise ValueError(f'nothing to pack under {source}')
    groups = split(files, parts)
    for i, names in enumerate(groups):
        with tempfile.NamedTemporaryFile('w') as listing:
            listing.write(''.join(f'{name}\0' for name in names))
            listing.flush()
            subprocess.run(['tar', '-C', str(source), '--null', '--verbatim-files-from', '-T', listing.name,
                            '--use-compress-program', 'zstd -T0', '-cf', str(out / f'part-{i}.tar.zst')],
                           check=True)
    (out / MANIFEST).write_text(json.dumps({'parts': len(groups), 'files': len(files)}))


def unpack_part(open_bundle, member, into):
    with zipfile.ZipFile(open_bundle()) as zipped, zipped.open(member) as data:
        tar = subprocess.Popen(['tar', '-C', str(into), '--use-compress-program', 'zstd', '-xf', '-'],
                               stdin=subprocess.PIPE)
        try:
            shutil.copyfileobj(data, tar.stdin, 1 << 20)  # a bad CRC raises here
        finally:
            # Closed whatever happened: tar waits for the end of its input.
            tar.stdin.close()
            code = tar.wait()
    if code:
        raise ValueError(f'tar failed on {member}: exit {code}')


def install_debs(paths, root='/', sudo=('sudo',)):
    """Each .deb's files straight into `root`. `dpkg --install` read its database
    of 217,000 files while the disk was busy unpacking: 4-6 s a shard. Best
    effort: the workflow's own steps run next and use apt for what is missing."""
    for path in paths:
        files = subprocess.Popen(['dpkg-deb', '--fsys-tarfile', str(path)], stdout=subprocess.PIPE)
        # /bin and /lib are links on Ubuntu; a directory entry must not replace one.
        code = subprocess.run([*sudo, 'tar', '-C', root, '--keep-directory-symlink', '--no-overwrite-dir', '-xf', '-'],
                              stdin=files.stdout, check=False).returncode
        files.stdout.close()
        if files.wait() or code:
            print(f'::warning::could not unpack {path.name}; apt will install it', flush=True)
            # A half-written program would look installed.
            subprocess.run([*sudo, 'rm', '-f', f'{root.rstrip("/")}/usr/bin/{path.name.split("_")[0]}'], check=False)


def unpack(open_bundle, into, scratch, started, install=install_debs):
    """`open_bundle()` is what ZipFile reads: a path, or a reader of a Download."""
    into.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(open_bundle()) as zipped:
        count = json.loads(zipped.read(MANIFEST))['parts']
        names = set(zipped.namelist())
        parts = [f'part-{i}.tar.zst' for i in range(count)]
        if not count or not names.issuperset(parts):
            raise ValueError(f'the bundle lacks parts: wants {count}, holds {sorted(names)}')
    debs = sorted(name for name in names if name.endswith('.deb'))

    def packages():
        with zipfile.ZipFile(open_bundle()) as zipped:
            paths = [Path(zipped.extract(name, scratch)) for name in debs]
        install(paths)

    with ThreadPoolExecutor(count + 1) as pool:
        installing = pool.submit(packages)
        for done in [pool.submit(unpack_part, open_bundle, part, into) for part in parts]:
            done.result()
        say(started, f'unpacked {count} parts')
        installing.result()
        say(started, f'put {len(debs)} packages in place')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def retried(action, what, tries=4):
    for attempt in range(1, tries + 1):
        try:
            return action()
        except (OSError, ValueError) as error:  # URLError and HTTPError are OSErrors
            if attempt == tries:
                raise
            print(f'retrying {what}: {error}', flush=True)
            time.sleep(attempt)


def api(path):
    return urllib.request.Request(f'https://api.github.com/{path}', headers={
        'Authorization': f'Bearer {os.environ["GH_TOKEN"]}', 'Accept': 'application/vnd.github+json'})


def signed_url(name):
    repo, run = os.environ['GITHUB_REPOSITORY'], os.environ['GITHUB_RUN_ID']

    def find():
        with urllib.request.urlopen(api(f'repos/{repo}/actions/runs/{run}/artifacts?name={name}'),
                                    timeout=30) as reply:
            found = json.load(reply)['artifacts']
        if not found:
            raise ValueError(f'run {run} has no artifact {name}')
        newest = max(found, key=lambda a: a['id'])
        # The API answers with a redirect to storage, which must not get the token.
        try:
            urllib.request.build_opener(NoRedirect).open(
                api(f'repos/{repo}/actions/artifacts/{newest["id"]}/zip'), timeout=30)
        except urllib.error.HTTPError as moved:
            if moved.code in (301, 302, 303, 307):
                return moved.headers['Location'], newest['size_in_bytes']
            raise
        raise ValueError('the artifact download did not redirect')

    return retried(find, f'artifact {name}')


class Download:
    """`url` arriving in `out`, `streams` byte ranges at a time. A reader gets
    bytes as soon as they are there, so unpacking does not wait for the end."""

    def __init__(self, url, size, out, chunk=CHUNK, streams=STREAMS):
        self.url, self.size, self.path, self.chunk = url, size, out, chunk
        with open(out, 'wb') as file:
            file.truncate(size)
        self.pool = ThreadPoolExecutor(streams)
        self.lock = threading.Lock()
        self.chunks = {}

    def want(self, index):
        with self.lock:
            if index not in self.chunks:
                self.chunks[index] = self.pool.submit(self.get, index * self.chunk)
            return self.chunks[index]

    def get(self, start):
        end = min(start + self.chunk, self.size) - 1

        def get():
            request = urllib.request.Request(self.url, headers={'Range': f'bytes={start}-{end}'})
            with urllib.request.urlopen(request, timeout=30) as reply:
                if reply.status != 206:
                    raise ValueError(f'no byte range: HTTP {reply.status}')
                data = reply.read()
            if len(data) != end - start + 1:
                raise ValueError(f'short range at {start}: {len(data)} bytes')
            with open(self.path, 'r+b') as file:
                os.pwrite(file.fileno(), data, start)

        retried(get, f'bytes {start}-{end}')

    def start(self):
        """Ask for everything, so that all the zip's members advance together."""
        with zipfile.ZipFile(self.reader()) as zipped:  # its directory is at the end
            offsets = sorted(info.header_offset for info in zipped.infolist())
        spans = list(zip(offsets, offsets[1:] + [self.size]))

        def progress(index):
            start = index * self.chunk
            if any(start <= first < start + self.chunk for first, _ in spans):
                return 0.0  # a member begins here
            return next(((start - first) / (end - first) for first, end in spans if first <= start < end), 0.0)

        for index in sorted(range((self.size + self.chunk - 1) // self.chunk), key=progress):
            self.want(index)

    def wait(self):
        for done in list(self.chunks.values()):
            done.result()

    def reader(self):
        return Reader(self)

    def close(self):
        self.pool.shutdown(wait=True, cancel_futures=True)


class Reader(io.RawIOBase):
    """One position in a Download; a read waits for the ranges it covers."""

    def __init__(self, download):
        self.download, self.at = download, 0
        self.file = open(download.path, 'rb', buffering=0)

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.at

    def seek(self, offset, whence=0):
        self.at = offset + (0, self.at, self.download.size)[whence]
        return self.at

    def read(self, count=-1):
        left = max(self.download.size - self.at, 0)
        count = left if count is None or count < 0 else min(count, left)
        if not count:
            return b''
        for index in range(self.at // self.download.chunk, (self.at + count - 1) // self.download.chunk + 1):
            self.download.want(index).result()  # raises what the range raised
        data = os.pread(self.file.fileno(), count, self.at)
        self.at += len(data)
        return data

    def close(self):
        self.file.close()
        super().close()


def scratch_root():
    """Memory if it has room, so the download does not compete for the disk."""
    shm = Path('/dev/shm')
    if shm.is_dir() and shutil.disk_usage(shm).free > 3 << 30:
        return shm
    return os.environ.get('RUNNER_TEMP')


def fetch(name, into):
    started = time.monotonic()
    with tempfile.TemporaryDirectory(dir=scratch_root()) as scratch:
        url, size = signed_url(name)
        download = Download(url, size, Path(scratch) / 'bundle.zip')
        try:
            download.start()

            def arrived():
                download.wait()
                say(started, f'downloaded {size / 1e6:.0f} MB')

            watcher = threading.Thread(target=arrived, daemon=True)
            watcher.start()
            unpack(download.reader, into, Path(scratch), started)
            download.wait()
            watcher.join()
        finally:
            download.close()


class BundleTests(unittest.TestCase):
    def test_a_deb_is_put_in_place_without_replacing_a_linked_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            (tmp / 'pkg/DEBIAN').mkdir(parents=True)
            (tmp / 'pkg/DEBIAN/control').write_text('Package: fake\nVersion: 1\nArchitecture: all\n'
                                                    'Maintainer: a <a@b.invalid>\nDescription: fake\n')
            (tmp / 'pkg/bin').mkdir()
            (tmp / 'pkg/bin/fake').write_text('x')
            deb = tmp / 'fake_1_all.deb'
            subprocess.run(['dpkg-deb', '--root-owner-group', '--build', str(tmp / 'pkg'), str(deb)],
                           check=True, stdout=subprocess.DEVNULL)
            root = tmp / 'root'
            (root / 'usr/bin').mkdir(parents=True)
            (root / 'bin').symlink_to('usr/bin')
            install_debs([deb], root=str(root), sudo=())
            self.assertTrue((root / 'bin').is_symlink())
            self.assertEqual((root / 'usr/bin/fake').read_text(), 'x')

    def test_split_keeps_every_file_once_and_balances(self):
        files = [(f'f{i}', size) for i, size in enumerate((90, 50, 40, 30, 20, 10, 0))]
        groups = split(files, 3)
        self.assertEqual(sorted(sum(groups, [])), sorted(name for name, _ in files))
        sizes = dict(files)
        self.assertEqual(sorted(sum(sizes[n] for n in g) for g in groups), [70, 80, 90])
        self.assertEqual(split([('a', 1)], 4), [['a']])

    def serve(self, body, broken=()):
        """A server of `body`'s byte ranges; those starting in `broken` fail."""
        import http.server

        class Ranges(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                start, end = map(int, self.headers['Range'].removeprefix('bytes=').split('-'))
                if start in broken:
                    self.send_error(500)
                    return
                self.send_response(206)
                self.send_header('Content-Length', str(end - start + 1))
                self.end_headers()
                self.wfile.write(body[start:end + 1])

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Ranges)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f'http://127.0.0.1:{server.server_port}/'

    def test_pack_then_unpack_while_downloading(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source, out = tmp / 'source', tmp / 'out'
            (source / 'target/debug').mkdir(parents=True)
            for i in range(6):
                (source / f'target/debug/bin {i}').write_bytes(os.urandom(5000 + i))
            (source / 'target/debug/bin 0').chmod(0o755)
            (source / 'target/debug/link').symlink_to('bin 1')
            pack(source, out)
            (out / 'fish_1_amd64.deb').write_bytes(b'deb')  # as the workflow adds it
            bundle = tmp / 'bundle.zip'
            with zipfile.ZipFile(bundle, 'w') as zipped:
                for file in out.iterdir():
                    zipped.write(file, file.name)
            body = bundle.read_bytes()
            installed = []
            into = tmp / 'into'
            download = Download(self.serve(body), len(body), tmp / 'got.zip', chunk=1000, streams=4)
            self.addCleanup(download.close)
            download.start()
            unpack(download.reader, into, tmp, time.monotonic(),
                   install=lambda paths: installed.extend(p.name for p in paths))
            download.wait()
            self.assertEqual((tmp / 'got.zip').read_bytes(), body)
            self.assertEqual(installed, ['fish_1_amd64.deb'])
            for i in range(6):
                name = f'target/debug/bin {i}'
                self.assertEqual((into / name).read_bytes(), (source / name).read_bytes())
            self.assertTrue(os.access(into / 'target/debug/bin 0', os.X_OK))
            self.assertEqual(os.readlink(into / 'target/debug/link'), 'bin 1')

            # A range that never arrives fails the unpack, not just its thread.
            with mock.patch('time.sleep'), mock.patch('builtins.print'):
                broken = Download(self.serve(body, broken=(8000,)), len(body), tmp / 'bad.zip',
                                  chunk=1000, streams=4)
                self.addCleanup(broken.close)
                with self.assertRaises(OSError):
                    broken.start()
                    unpack(broken.reader, tmp / 'bad', tmp, time.monotonic(), install=lambda _: None)

            short = tmp / 'short.zip'
            with zipfile.ZipFile(short, 'w') as zipped:
                for file in out.iterdir():
                    if file.name != 'part-1.tar.zst':
                        zipped.write(file, file.name)
            with self.assertRaisesRegex(ValueError, 'lacks parts'):
                unpack(lambda: short, tmp / 'other', tmp, time.monotonic(), install=lambda _: None)


def main():
    if sys.argv[1:] == ['--self-test']:
        return not unittest.TextTestRunner().run(
            unittest.defaultTestLoader.loadTestsFromTestCase(BundleTests)).wasSuccessful()
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest='mode', required=True)
    packing = modes.add_parser('pack')
    packing.add_argument('--from', dest='source', type=Path, required=True)
    packing.add_argument('--out', type=Path, required=True)
    fetching = modes.add_parser('fetch')
    fetching.add_argument('--name', required=True)
    fetching.add_argument('--into', type=Path, required=True)
    args = parser.parse_args()
    if args.mode == 'pack':
        pack(args.source, args.out)
    else:
        fetch(args.name, args.into)
    return 0


if __name__ == '__main__':
    sys.exit(main())
