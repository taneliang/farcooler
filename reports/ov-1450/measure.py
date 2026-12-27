# Private scratch daemon: per-call tmux wall times (ov-1450).
# usage: FARCOOLER_SCRATCH=… CARGO_TARGET_DIR=… python3 -I measure.py LABEL BUSY IDLE SECONDS [BINDIR]
import os, re, sys, json, time, shutil, subprocess, datetime as dt, collections
label, busy, idle, secs = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
S = os.environ['FARCOOLER_SCRATCH']; B = sys.argv[5] if len(sys.argv) > 5 else os.environ['CARGO_TARGET_DIR'] + '/debug'
env = {k: v for k, v in os.environ.items() if not (k.startswith('FARCOOLER_') or k.startswith('TMUX'))}
D = f'{S}/m-{label}'; shutil.rmtree(D, ignore_errors=True)
for d in ('h', 'u', 'root/repo'): os.makedirs(f'{D}/{d}')
env.update(FARCOOLER_HOME=f'{D}/h', HOME=f'{D}/u', SHELL='/bin/sh', RUST_LOG='farcooler=info,warn,farcooler_tmux::calls=debug')
def run(*a): return subprocess.run(a, env=env, check=True, capture_output=True, text=True).stdout
g = ['git', '-C', f'{D}/root/repo']
run(*g, 'init', '-q', '-b', 'main'); run(*g, '-c', 'user.name=m', '-c', 'user.email=m@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init')
daemon = subprocess.Popen([f'{B}/farcoolerd'], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
C = f'{B}/farcooler'
try:
    for _ in range(100):
        try: run(C, 'status'); break
        except subprocess.CalledProcessError: time.sleep(0.2)
    run(C, 'root', 'add', f'{D}/root'); run(C, 'repo', 'register', f'{D}/root/repo')
    wt = json.loads(run(C, '--json', 'worktree', 'list'))['worktrees'][0]['id']
    ids = []
    for i in range(busy + idle):
        out = run(C, '--json', 'terminal', 'create', wt)
        try: ids.append(json.loads(out)['id'])
        except Exception: ids.append(out.split()[1])
    time.sleep(2)
    for i in ids[:busy]:
        run(C, 'terminal', 'send', i, "sh -c 'while :; do date; sleep 0.5; done'\n")
    time.sleep(10)
    start, load0 = dt.datetime.now(dt.timezone.utc), os.getloadavg()
    time.sleep(secs)
    end, load1 = dt.datetime.now(dt.timezone.utc), os.getloadavg()
    sock = 'farcooler-' + open(f'{D}/h/install-id').read().strip().replace('-', '')
    tmux_up = subprocess.run(['tmux', '-L', sock, 'list-panes', '-a'], env=env, capture_output=True, text=True).stdout.count('\n')
finally:
    daemon.terminate(); daemon.wait()
    if os.path.exists(f'{D}/h/install-id'):
        subprocess.run(['tmux', '-L', 'farcooler-' + open(f'{D}/h/install-id').read().strip().replace('-', ''), 'kill-server'], env=env, capture_output=True)
calls = []
for name in os.listdir(f'{D}/h/logs'):
    for line in open(f'{D}/h/logs/{name}', errors='replace'):
        line = re.sub(r'\x1b\[[0-9;]*m', '', line)
        if 'tmux call' not in line: continue
        t = dt.datetime.fromisoformat(line.split()[0].replace('Z', '+00:00'))
        us = int(re.search(r'micros=(\d+)', line).group(1))
        if start <= t <= end: calls.append((t.timestamp(), re.search(r'verb="?([\w-]+)', line).group(1), us / 1000))
def q(v, p): return v[min(len(v) - 1, int(p * len(v)))]
by = collections.defaultdict(list)
for _, verb, ms in calls: by[verb].append(ms)
print(f'{label}: busy={busy} idle={idle} window={secs}s panes={tmux_up} load1 {load0[0]:.1f}->{load1[0]:.1f}')
print('| command | calls | per min | p50 ms | p90 ms | p99 ms | max ms | total ms |\n| --- | --: | --: | --: | --: | --: | --: | --: |')
for verb, v in sorted(by.items(), key=lambda kv: -sum(kv[1])) + [('all', [c[2] for c in calls])]:
    v = sorted(v)
    print(f'| {verb} | {len(v)} | {len(v)*60/secs:.0f} | {q(v,.5):.1f} | {q(v,.9):.1f} | {q(v,.99):.1f} | {v[-1]:.1f} | {sum(v):.0f} |')
union, hi = 0.0, 0.0
for s, e in sorted((t - ms / 1000, t) for t, _, ms in calls):
    union += max(0, e - max(s, hi)); hi = max(hi, e)
print(f'duty cycle: {100*union/secs:.2f}% of wall time had a tmux client running ({100*sum(c[2] for c in calls)/1000/secs:.2f}% summed)')
