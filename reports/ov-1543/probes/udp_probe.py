# Unauthenticated TURN Allocate from fresh UDP sockets; counts sockets never answered.
import os, socket, struct, sys, time, select
host, port, n = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
bind = sys.argv[4] if len(sys.argv) > 4 else "0.0.0.0"
MT = int(sys.argv[5], 16) if len(sys.argv) > 5 else 3
addr = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_DGRAM)[0][4]
def allocate():
    tid = os.urandom(12)
    attr = struct.pack("!HHB3x", 0x0019, 4, 17) if MT == 3 else b""
    return tid, struct.pack("!HHI", MT, len(attr), 0x2112A442) + tid + attr
schedule = [0.2, 0.4, 0.8, 1.6, 1.6, 1.6, 1.6]
results = []
for i in range(n):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind((bind, 0))
    tid, msg = allocate(); t0 = time.monotonic(); got = None
    for k, wait in enumerate(schedule):
        s.sendto(msg, addr)
        end = time.monotonic() + wait
        while got is None and (left := end - time.monotonic()) > 0:
            r, _, _ = select.select([s], [], [], left)
            if r:
                data, _ = s.recvfrom(2048)
                if data[8:20] == tid: got = (k, time.monotonic() - t0, struct.unpack("!H", data[:2])[0])
        if got: break
    results.append(got); s.close()
lost = [i for i, g in enumerate(results) if g is None]
retx = sum(1 for g in results if g and g[0] > 0)
ms = sorted(g[1] * 1000 for g in results if g)
print(f"{host}:{port} from {bind}: {n - len(lost)} of {n} answered; {retx} needed a retransmit; never answered: {lost}; first-answer ms p50 {ms[len(ms)//2]:.0f} max {ms[-1]:.0f}; types {sorted(set(hex(g[2]) for g in results if g))}")
