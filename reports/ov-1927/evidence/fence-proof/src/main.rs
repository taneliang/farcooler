use farcooler_fence::{render, Grant, parse, scope_from_word};
use farcooler_protocol::v1::Scope;

const K: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFJhEUXBcOjzsos5aFyw6hfDrERWHei9akIudYJGG2gR";

fn main() {
    let cases: Vec<(&str, String, &str, &str, Scope, Grant)> = vec![
        ("newline in received key", format!("{K} a\ncommand=\"sh\" {K} x"), "L", "c1", Scope::Read, Grant::FarCooler),
        ("options prefix on received key", format!("command=\"/bin/sh\" {K} x"), "L", "c1", Scope::Read, Grant::FarCooler),
        ("quote in client id", K.to_string(), "L", "c1\" ssh-ed25519 AAAA", Scope::Read, Grant::FarCooler),
        ("space in client id", K.to_string(), "L", "c1 --scope host_admin", Scope::Read, Grant::FarCooler),
        ("newline/quote/$() in label", K.to_string(), "a\"\n$(id)`x`;rm", "c1", Scope::Read, Grant::FarCooler),
        ("comment with quote/command in key", format!("{K} \"; command=\"sh"), "L", "c1", Scope::Read, Grant::FarCooler),
        ("client id = --scope", K.to_string(), "L", "--scope", Scope::Read, Grant::FarCooler),
        ("client id = -", K.to_string(), "L", "-", Scope::Read, Grant::FarCooler),
        ("shell line at control", K.to_string(), "L", "c1", Scope::Control, Grant::Shell),
        ("unspecified scope", K.to_string(), "L", "c1", Scope::Unspecified, Grant::FarCooler),
        ("rsa key", "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ x".to_string(), "L", "c1", Scope::Read, Grant::FarCooler),
        ("tab-separated options", format!("restrict\tcommand=\"x\" {K}"), "L", "c1", Scope::Read, Grant::FarCooler),
    ];
    for (what, key, label, id, scope, grant) in cases {
        match render(&key, label, id, scope, grant) {
            Ok(line) => {
                let entries = parse(&format!("{}\n{line}\n{}\n", farcooler_fence::BEGIN, farcooler_fence::END)).unwrap();
                let e = &entries[0];
                println!("ACCEPTED {what:40} -> {line}\n          reparsed client={:?} scope={:?} lines={}", e.client_id, e.scope, line.lines().count());
            }
            Err(r) => println!("refused  {what:40} -> {r:?}"),
        }
    }
    // What the daemon's argv parser does with a hostile-but-allowed client id
    for argv in [vec!["--stdio","--client","--scope","--scope","read"], vec!["--stdio","--client","x","--scope","read","--scope","host_admin"]] {
        let after = |f: &str| argv.iter().position(|a| *a == f).map(|i| argv.get(i+1).copied().unwrap_or(""));
        println!("argv {:?}: scope word {:?} -> {:?}", argv, after("--scope"), after("--scope").map(scope_from_word));
    }
}
