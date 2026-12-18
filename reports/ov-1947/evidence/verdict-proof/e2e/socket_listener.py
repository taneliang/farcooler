# The step's hook socket: logs every line a process sends it.
import os, socket, sys
path, log = sys.argv[1], sys.argv[2]
s = socket.socket(socket.AF_UNIX); s.bind(path); s.listen(8)
print("ready", flush=True)
while True:
    c, _ = s.accept()
    with open(log, "a") as f: f.write("LINE: " + c.recv(65536).decode(errors="replace") + "\n")
    c.close()
