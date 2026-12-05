//! Lines enrolled while the tunnel existed end their forced command with
//! `--node-key …` (deleted in ov-1538). The flag is ignored when the line
//! runs, so those devices still log in; this takes it off once, at start, so
//! the file carries no key nothing reads (`fence::without_node_key`).

use farcooler_core::Result;
use farcooler_fence as fence;

use super::{Refusal, blocking};
use crate::service::Service;

/// Rebuild every line of ours that carries a node key without it, in one
/// write, and answer how many changed. A file with none is left untouched,
/// with no write and no backup, and a runner with no `authorized_keys` has
/// nothing to do.
pub async fn strip_node_keys(svc: &Service) -> Result<usize> {
    let path = svc.authorized_keys().to_path_buf();
    if !path.exists() {
        return Ok(0);
    }
    blocking(move || {
        fence::update_then(&path, fence::AUTHORIZED_KEYS, fence::Placement::Last, |entries| {
            let (mut ours, mut foreign, mut changed) = (Vec::new(), Vec::new(), 0);
            for entry in entries {
                // A line that can't be rebuilt keeps its bytes: the flag is
                // harmless, and losing the line would lose the device.
                let line = match fence::without_node_key(entry) {
                    Ok(Some(line)) => {
                        changed += 1;
                        line
                    }
                    Ok(None) => entry.line.clone(),
                    Err(rejected) => {
                        tracing::warn!(client = %entry.client_id, %rejected, "left a line's node key in place");
                        entry.line.clone()
                    }
                };
                if entry.client_id.is_empty() { foreign.push(line) } else { ours.push(line) }
            }
            let change = if changed == 0 { fence::Change::Leave } else { fence::Change::Write { entries: ours, foreign } };
            Ok::<_, Refusal>((change, changed))
        }, |_| Ok(()))
    })
    .await
}

#[cfg(test)]
mod tests {
    use farcooler_protocol::v1::Scope;

    use super::*;

    const KEY: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIi";
    const NODE: &str = "3q2-7wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

    /// A Key A line as the tunnel's builds wrote it.
    fn with_flag(line: &str) -> String {
        let at = line.find("\" ").expect("a forced command");
        format!("{} --node-key {NODE}{}", &line[..at], &line[at..])
    }

    #[tokio::test]
    async fn a_line_written_with_a_node_key_loses_it_and_nothing_else() {
        let root = tempfile::tempdir().unwrap();
        let ssh = root.path().join("ssh");
        let svc = Service::open_in(root.path().join("state")).await.unwrap().enrolling_into(ssh.join("authorized_keys"));
        let today = fence::render(KEY, "Bob's iPhone", "phone-b", Scope::Read, fence::Grant::FarCooler).unwrap();
        let foreign = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMz someone";
        let path = svc.authorized_keys().to_path_buf();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, format!("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIERERERERERERERERERERERERERERERERERERERERERERE outside\n{}\n{}\n{foreign}\n{}\n", fence::BEGIN, with_flag(&today), fence::END)).unwrap();

        assert_eq!(strip_node_keys(&svc).await.unwrap(), 1);
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("--node-key"), "{text}");
        assert!(text.contains(&today), "{text}");
        assert!(text.contains(foreign) && text.contains(" outside\n"), "{text}");

        // Nothing left to do: no second write.
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        assert_eq!(strip_node_keys(&svc).await.unwrap(), 0);
        assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), modified);
    }
}
