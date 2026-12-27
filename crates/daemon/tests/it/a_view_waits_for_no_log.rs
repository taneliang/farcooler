//! A step's view starts where the database's log is gone since it was planned, and hides the one that comes next (ov-2162).
//!
//! What stands in for `bwrap` here writes down what it was asked to mount, so this needs no namespaces.
#![cfg(target_os = "linux")]
use std::os::unix::fs::PermissionsExt;
use std::process::Command;

#[test]
fn a_log_that_went_since_the_plan_is_made_again_and_mounted_over() {
    let dir = tempfile::tempdir().unwrap();
    let base = std::fs::canonicalize(dir.path()).unwrap();
    let at = |name: &str| base.join(name).to_string_lossy().into_owned();
    std::fs::write(at("bwrap"), format!("#!/bin/sh\n[ \"$1\" = --args ] && tr '\\0' '\\n' < \"/proc/self/fd/$2\" > '{}'\n", at("asked"))).unwrap();
    std::fs::set_permissions(at("bwrap"), std::fs::Permissions::from_mode(0o700)).unwrap();
    for name in ["nothing", "view.started"] { std::fs::write(at(name), "").unwrap(); }
    // A log that is there, one that isn't, and an old copy of the database that isn't either.
    std::fs::write(at("farcooler.db-wal"), "commits").unwrap();
    let hidden = ["farcooler.db-wal", "farcooler.db-shm", "farcooler.db.bak-1"].map(at);
    let arguments: Vec<String> = hidden.iter().flat_map(|path| ["--ro-bind".into(), at("nothing"), path.clone()]).collect();
    std::fs::write(at("view.args"), serde_json::to_vec(&serde_json::json!({ "arguments": arguments, "lasting": hidden[..2],
        "read_only": [], "hidden": hidden.iter().map(|path| (path, true)).collect::<Vec<_>>() })).unwrap()).unwrap();

    let entered = Command::new(env!("CARGO_BIN_EXE_farcoolerd")).args(["--step-view", &at("bwrap"), &at("view.args"), "--", "true"]).output().unwrap();
    assert!(entered.status.success(), "{entered:?} {}", std::fs::read_to_string(at("view.started")).unwrap());
    let asked = std::fs::read_to_string(at("asked")).unwrap();
    let mounted: Vec<&str> = asked.lines().filter(|line| line.starts_with(&at("farcooler"))).collect();
    assert_eq!(mounted, &hidden[..2], "both files of the log, and not the copy that is gone: {asked}");
    assert_eq!(std::fs::read(&hidden[0]).unwrap(), b"commits", "one that is there is left as it is");
    let made = std::fs::metadata(&hidden[1]).unwrap();
    assert_eq!((made.len(), made.permissions().mode() & 0o777), (0, 0o600));
}
