"""Types at the real prompts through a pty, with a throwaway key and repository."""
import json, os, pty, select, subprocess, sys, tempfile, time
here = os.path.dirname(os.path.abspath(__file__)); root = tempfile.mkdtemp(dir=os.environ.get("FARCOOLER_SCRATCH"))
PASS = "throwaway-passphrase-0123456789"
sh = lambda c, **k: subprocess.run(c, shell=True, check=True, cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **k)
sh("mkdir -p repo/services/native/certs keys && openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out p.pem && "
   f"openssl pkcs8 -topk8 -v2 aes-256-cbc -iter 1000 -in p.pem -passout pass:{PASS} -out keys/k.pem && "
   "openssl req -x509 -new -sha256 -days 30 -subj /CN=t -addext keyUsage=critical,digitalSignature -addext extendedKeyUsage=critical,codeSigning -key p.pem -out repo/services/native/certs/certificate.pem && "
   "cd repo && git init -q && git add . && git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm x")
pid, fd = pty.fork()
if pid == 0:
    os.execvp("node", ["node", here + "/driver.mjs", root + "/repo", root + "/keys/k.pem", root + "/store"])
seen, stage, end = "", 0, time.time() + 30
def type_(s):
    time.sleep(2)
    for c in s: os.write(fd, c.encode()); time.sleep(0.02)
while time.time() < end:
    if select.select([fd], [], [], 0.2)[0]:
        try: seen += os.read(fd, 4096).decode(errors="replace")
        except OSError: break
    if stage == 0 and 'Type "sign"' in seen: type_("sign\r"); stage = 1
    prompts = seen.count("The key's passphrase:")
    if stage and prompts >= stage: type_(PASS + "\r"); stage += 1
try: os.kill(pid, 15)
except OSError: pass
time.sleep(1)
got = json.load(open(here + "/survivor.json")); os.remove(here + "/survivor.json")
print("signed:", "SIGNED {" in seen); print("times the owner was asked for the passphrase:", seen.count("The key's passphrase:"))
print(json.dumps(got, indent=2)); print("passphrase, exactly as typed, was taken:", got["keystrokesTaken"].strip() == PASS)
