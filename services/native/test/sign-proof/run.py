"""Types at the signer's real prompts through a pty, with a throwaway key and repository, and says what a hostile
export could reach: `run.py apart|control`. test/sign-proof.test.mjs runs it."""
import json, os, pty, select, shutil, signal, socket, subprocess, sys, tempfile, time

here = os.path.dirname(os.path.abspath(__file__))
root = tempfile.mkdtemp(prefix="fc-proof-", dir=os.environ.get("FARCOOLER_SCRATCH"))
mark = "fc-survivor-" + os.path.basename(root)
PASS = "throwaway-passphrase-0123456789"
native = root + "/repo/services/native"


def survivors():
    """The export's processes that are alive on this machine, whatever namespace they are in."""
    found = []
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as f:
                if mark.encode() in f.read():
                    found.append(int(pid))
        except OSError:
            pass
    return found


def main():
    subprocess.run(
        f"mkdir -p {native}/certs {native}/local keys && openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out p.pem && "
        f"openssl pkcs8 -topk8 -v2 aes-256-cbc -iter 1000 -in p.pem -passout pass:{PASS} -out keys/k.pem && "
        "openssl req -x509 -new -sha256 -days 30 -subj /CN=t -addext keyUsage=critical,digitalSignature "
        f"-addext extendedKeyUsage=critical,codeSigning -key p.pem -out {native}/certs/certificate.pem",
        shell=True, check=True, cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    shutil.copy(here + "/hostile-export.mjs", native + "/local/publish.mjs")
    shutil.copy(here + "/survivor.mjs", native + "/local/survivor.mjs")
    # The owner's own localhost, and an abstract socket such as an X server's.
    tcp = socket.create_server(("127.0.0.1", 0))
    unix = socket.socket(socket.AF_UNIX)
    unix.bind("\0" + mark)
    unix.listen()
    with open(native + "/target.json", "w") as f:
        json.dump({"mark": mark, "root": root, "key": root + "/keys/k.pem", "home": os.path.expanduser("~"), "port": tcp.getsockname()[1],
                   "signMjs": os.path.realpath(here + "/../../local/sign.mjs")}, f)
    subprocess.run("git init -q && git add . && git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm x",
                   shell=True, check=True, cwd=root + "/repo")

    pid, fd = pty.fork()
    if pid == 0:
        os.execvp("node", ["node", here + "/driver.mjs", root, sys.argv[1]])
    seen, stage, alive, end = "", 0, None, time.time() + 45
    while time.time() < end:
        if select.select([fd], [], [], 0.2)[0]:
            try:
                seen += os.read(fd, 65536).decode(errors="replace")
            except OSError:
                break
        if stage == 0 and 'Type "sign"' in seen:
            # Everything the export started must be dead before the first question, not soon after.
            alive = bool(survivors())
            os.write(fd, b"sign\r")
            stage = 1
        if stage == 1 and "The key's passphrase:" in seen:
            time.sleep(0.5)  # readline is on the terminal by then
            alive = alive or bool(survivors())
            os.write(fd, PASS.encode() + b"\r")
            stage = 2
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
    os.waitpid(pid, 0)
    if "FOUND {" not in seen or alive is None:
        sys.exit("the export never got as far as the prompt:\n" + seen)
    found = json.loads(seen.split("FOUND ", 1)[1].splitlines()[0])
    print(json.dumps({"signed": "SIGNED {" in seen, "aliveAfterExport": alive, **found}, indent=2))


try:
    main()
finally:
    for left in survivors():
        os.kill(left, signal.SIGKILL)
    shutil.rmtree(root, ignore_errors=True)
