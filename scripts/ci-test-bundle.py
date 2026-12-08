#!/usr/bin/env python3
"""ov-1725: get CI's proven Linux test build onto a shard in seconds.

`pack` splits the extraction scripts/rust-shards.py proved into a few tar.zst
parts; the workflow adds the .debs the shards install beside them. `fetch` downloads that artifact in
parallel byte ranges (one stream took 15-223 s for 1 GB), then unpacks the parts
side by side while the .debs install. Shards run nextest on the unpacked tree
with --binaries-metadata, so nothing is extracted a second time.

  ci-test-bundle.py pack --from DIR --out DIR
  ci-test-bundle.py fetch --name ARTIFACT --into DIR

`fetch` reads GH_TOKEN, GITHUB_REPOSITORY and GITHUB_RUN_ID.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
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


def unpack_part(bundle, member, into):
    with zipfile.ZipFile(bundle) as zipped, zipped.open(member) as data:
        tar = subprocess.Popen(['tar', '-C', str(into), '--use-compress-program', 'zstd', '-xf', '-'],
                               stdin=subprocess.PIPE)
        try:
            shutil.copyfileobj(data, tar.stdin, 1 << 20)  # a bad CRC raises here
            tar.stdin.close()
        finally:
            code = tar.wait()
    if code:
        raise ValueError(f'tar failed on {member}: exit {code}')


def install_debs(paths):
    """Best effort: the workflow's own install steps run next and use apt for anything missing."""
    if not paths:
        return
    # The man page index is rebuilt after every install unless this is gone.
    subprocess.run(['sudo', 'rm', '-f', '/var/lib/man-db/auto-update'], check=False)
    code = subprocess.run(['sudo', 'dpkg', '--install', *map(str, paths)], check=False).returncode
    if code:
        print(f'::warning::dpkg could not install the bundled packages (exit {code}); apt will', flush=True)
        subprocess.run(['sudo', 'dpkg', '--remove', '--force-remove-reinstreq',
                        *[p.name.split('_')[0] for p in paths]], check=False)


def unpack(bundle, into, scratch, started, install=install_debs):
    into.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(bundle) as zipped:
        count = json.loads(zipped.read(MANIFEST))['parts']
        names = set(zipped.namelist())
        parts = [f'part-{i}.tar.zst' for i in range(count)]
        if not count or not names.issuperset(parts):
            raise ValueError(f'the bundle lacks parts: wants {count}, holds {sorted(names)}')
        debs = [Path(zipped.extract(name, scratch)) for name in sorted(names) if name.endswith('.deb')]
    with ThreadPoolExecutor(count + 1) as pool:
        packages = pool.submit(install, debs)
        for done in [pool.submit(unpack_part, bundle, part, into) for part in parts]:
            done.result()
        say(started, f'unpacked {count} parts')
        packages.result()
        say(started, f'installed {len(debs)} packages')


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


def download(url, size, out, chunk=CHUNK, streams=STREAMS):
    """`url` into `out`, `streams` byte ranges at a time."""
    with open(out, 'wb') as file:
        file.truncate(size)

        def one(start):
            end = min(start + chunk, size) - 1

            def get():
                request = urllib.request.Request(url, headers={'Range': f'bytes={start}-{end}'})
                with urllib.request.urlopen(request, timeout=30) as reply:
                    if reply.status != 206:
                        raise ValueError(f'no byte range: HTTP {reply.status}')
                    data = reply.read()
                if len(data) != end - start + 1:
                    raise ValueError(f'short range at {start}: {len(data)} bytes')
                os.pwrite(file.fileno(), data, start)

            retried(get, f'bytes {start}-{end}')

        with ThreadPoolExecutor(streams) as pool:
            list(pool.map(one, range(0, size, chunk)))


def fetch(name, into):
    started = time.monotonic()
    with tempfile.TemporaryDirectory(dir=os.environ.get('RUNNER_TEMP')) as scratch:
        url, size = signed_url(name)
        bundle = Path(scratch) / 'bundle.zip'
        download(url, size, bundle)
        say(started, f'downloaded {size / 1e6:.0f} MB')
        unpack(bundle, into, Path(scratch), started)


class BundleTests(unittest.TestCase):
    def test_split_keeps_every_file_once_and_balances(self):
        files = [(f'f{i}', size) for i, size in enumerate((90, 50, 40, 30, 20, 10, 0))]
        groups = split(files, 3)
        self.assertEqual(sorted(sum(groups, [])), sorted(name for name, _ in files))
        sizes = dict(files)
        self.assertEqual(sorted(sum(sizes[n] for n in g) for g in groups), [70, 80, 90])
        self.assertEqual(split([('a', 1)], 4), [['a']])

    def test_pack_download_in_ranges_and_unpack(self):
        import http.server
        import threading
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

            class Ranges(http.server.BaseHTTPRequestHandler):
                def do_GET(self):
                    start, end = map(int, self.headers['Range'].removeprefix('bytes=').split('-'))
                    self.send_response(206)
                    self.send_header('Content-Length', str(end - start + 1))
                    self.end_headers()
                    self.wfile.write(body[start:end + 1])

                def log_message(self, *args):
                    pass

            server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Ranges)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                got = tmp / 'got.zip'
                download(f'http://127.0.0.1:{server.server_port}/', len(body), got, chunk=1000, streams=4)
            finally:
                server.shutdown()
                server.server_close()
            self.assertEqual(got.read_bytes(), body)
            installed = []
            into = tmp / 'into'
            unpack(got, into, tmp, time.monotonic(), install=lambda paths: installed.extend(p.name for p in paths))
            self.assertEqual(installed, ['fish_1_amd64.deb'])
            for i in range(6):
                name = f'target/debug/bin {i}'
                self.assertEqual((into / name).read_bytes(), (source / name).read_bytes())
            self.assertTrue(os.access(into / 'target/debug/bin 0', os.X_OK))
            self.assertEqual(os.readlink(into / 'target/debug/link'), 'bin 1')

            short = tmp / 'short.zip'
            with zipfile.ZipFile(short, 'w') as zipped:
                for file in out.iterdir():
                    if file.name != 'part-1.tar.zst':
                        zipped.write(file, file.name)
            with self.assertRaisesRegex(ValueError, 'lacks parts'):
                unpack(short, tmp / 'other', tmp, time.monotonic(), install=lambda _: None)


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
