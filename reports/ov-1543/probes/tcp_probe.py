import os, socket, struct, sys, time, ssl
host, port, n, tls = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4] == "tls"
ctx = ssl.create_default_context()
res = {"ok": 0, "connect_fail": [], "no_answer": [], "tls_fail": []}
ct = []
for i in range(n):
    s = socket.socket(); s.settimeout(8); t0 = time.monotonic()
    try:
        s.connect((host, port))
    except Exception as e:
        res["connect_fail"].append(i); s.close(); continue
    ct.append((time.monotonic() - t0) * 1000)
    try:
        if tls: s = ctx.wrap_socket(s, server_hostname=host)
    except Exception as e:
        res["tls_fail"].append(i); s.close(); continue
    tid = os.urandom(12); attr = struct.pack("!HHB3x", 0x0019, 4, 17)
    s.sendall(struct.pack("!HHI", 3, len(attr), 0x2112A442) + tid + attr)
    try:
        d = s.recv(2048); ok = d[8:20] == tid
    except Exception: ok = False
    (res.__setitem__("ok", res["ok"] + 1) if ok else res["no_answer"].append(i)); s.close()
ct.sort()
print(f"{host}:{port} {'tls' if tls else 'tcp'}: {res['ok']} of {n} answered; connect failed {res['connect_fail']}; tls failed {res['tls_fail']}; no answer {res['no_answer']}; connect ms p50 {ct[len(ct)//2]:.0f} max {ct[-1]:.0f}")
