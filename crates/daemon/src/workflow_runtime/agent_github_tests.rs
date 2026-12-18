//! An agent's environment reaches no GitHub credential of the owner's (ov-1943).
//!
//! A fake home holds an owner login the way this runner's does: a gh login in `~/.config/gh/hosts.yml`, the
//! owner's global git config naming `gh auth git-credential` (and the store helper) for the origin. The same
//! commands run with that home, once as the owner's terminal would and once with the agent's scoping: the first
//! reaches the owner's token (so the fixture is real), the second does not. The origin is a local HTTP server that
//! asks for a login and records every `Authorization` header it is sent, so a push proves what it signed in with.

use super::*;
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Output};

const OWNER_TOKEN: &str = "gho_ownersFakeTokenOv1943";
const READ_ONLY_TOKEN: &str = "github_pat_readOnlyFakeOv1943";

/// An origin that answers every request with a sign-in challenge, and the `Authorization` headers it saw.
struct Origin { url: String, seen: std::sync::Arc<std::sync::Mutex<Vec<String>>> }

fn origin() -> Origin {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/owner/repo.git", listener.local_addr().unwrap().port());
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = seen.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            while reader.read_line(&mut line).is_ok_and(|n| n > 0) && line != "\r\n" {
                if line.to_ascii_lowercase().starts_with("authorization:") { log.lock().unwrap().push(line.trim().to_string()); }
                line.clear();
            }
            let _ = stream.write_all(b"HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"GitHub\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        }
    });
    Origin { url, seen }
}

/// A home signed in as the owner: gh's login and git's helpers for `url`, as `gh auth setup-git` writes them.
fn owner_home(base: &Path, url: &str, gh: Option<&Path>) -> PathBuf {
    let home = base.join("home");
    std::fs::create_dir_all(home.join(".config/gh")).unwrap();
    std::fs::write(home.join(".config/gh/hosts.yml"),
        format!("github.com:\n    oauth_token: {OWNER_TOKEN}\n    user: owner\n    git_protocol: https\n")).unwrap();
    let origin = url.split("/owner").next().unwrap();
    let mut config = format!("[credential]\n\thelper = store\n[credential \"{origin}\"]\n");
    if let Some(gh) = gh { config.push_str(&format!("\thelper = !'{}' auth git-credential\n", gh.display())); }
    std::fs::write(home.join(".gitconfig"), config).unwrap();
    std::fs::write(home.join(".git-credentials"), format!("{}\n", origin.replace("://", &format!("://owner:{OWNER_TOKEN}@")))).unwrap();
    home
}

/// The environment a command starts with: the fake home, and nothing of this process's own.
fn base_environment(home: &Path) -> BTreeMap<String, String> {
    [("HOME", home.to_string_lossy().into_owned()), ("PATH", "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin".into()),
        ("GIT_CONFIG_NOSYSTEM", "1".into()), ("XDG_STATE_HOME", home.join(".state").to_string_lossy().into_owned()),
        ("GIT_TERMINAL_PROMPT", "0".into())]
        .into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

fn run(program: &str, args: &[&str], dir: &Path, environment: &BTreeMap<String, String>) -> Output {
    Command::new(program).args(args).current_dir(dir).env_clear().envs(environment)
        .stdin(std::process::Stdio::null()).output().unwrap()
}

fn text(output: &Output) -> String {
    format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr))
}

/// A repository with one commit, to push.
fn repository(base: &Path, environment: &BTreeMap<String, String>) -> PathBuf {
    let repo = base.join("repo");
    assert!(run("git", &["init", "-q", repo.to_str().unwrap()], base, environment).status.success());
    let commit = run("git", &["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "x"], &repo, environment);
    assert!(commit.status.success(), "{}", text(&commit));
    repo
}

#[test]
fn an_agents_push_and_gh_reach_no_owner_token_where_the_owners_terminal_does() {
    if !Command::new("git").arg("--version").output().is_ok_and(|o| o.status.success()) { return; }
    let gh = farcooler_core::programs::find("gh");
    let base = farcooler_core::scratch::dir("agent-gh");
    let origin = origin();
    let home = owner_home(&base, &origin.url, gh.as_deref());
    let owner = base_environment(&home);
    let repo = repository(&base, &owner);
    let push = ["push", origin.url.as_str(), "HEAD:refs/heads/main"];

    // The owner's terminal: the push signs in with the owner's token (it fails only because the origin is fake).
    let pushed = run("git", &push, &repo, &owner);
    let sent = std::mem::take(&mut *origin.seen.lock().unwrap());
    assert!(!sent.is_empty(), "the fixture's owner login must reach the push: {}", text(&pushed));
    if let Some(gh) = &gh {
        let token = run(gh.to_str().unwrap(), &["auth", "token"], &repo, &owner);
        assert_eq!(String::from_utf8_lossy(&token.stdout).trim(), OWNER_TOKEN, "the fixture's owner login must reach gh");
    }

    // An agent's session: the same home and commands, scoped as a Build step is.
    let engine = base.join("engine");
    std::fs::create_dir_all(&engine).unwrap();
    let folder = prepare(&engine).unwrap();
    let mut agent = owner.clone();
    agent.insert("GH_TOKEN".into(), OWNER_TOKEN.into()); // a token the command carried is taken away too
    scope(&mut agent, &folder, holds_token(&folder), gh.as_deref());
    let pushed = run("git", &push, &repo, &agent);
    assert!(!pushed.status.success(), "an agent's push must fail");
    assert!(text(&pushed).contains("terminal prompts disabled"), "it fails at sign-in, asking for a login no one gives: {}", text(&pushed));
    assert_eq!(*origin.seen.lock().unwrap(), Vec::<String>::new(), "an agent's push sends no credential at all");
    if let Some(gh) = &gh {
        let token = run(gh.to_str().unwrap(), &["auth", "token"], &repo, &agent);
        assert!(!text(&token).contains(OWNER_TOKEN), "gh in an agent's session holds no owner token: {}", text(&token));
        assert_eq!(String::from_utf8_lossy(&token.stdout).trim(), NO_TOKEN, "only the placeholder, which is no credential");
    }
    assert!(std::fs::read_dir(&folder).unwrap().next().is_none(), "nothing wrote a login into the agents' folder");
}

#[test]
fn a_read_only_token_the_owner_put_in_the_agents_folder_is_the_only_one_an_agent_reaches() {
    let Some(gh) = farcooler_core::programs::find("gh") else { return };
    if !Command::new("git").arg("--version").output().is_ok_and(|o| o.status.success()) { return; }
    let base = farcooler_core::scratch::dir("agent-gh-read-only");
    let origin = origin();
    let home = owner_home(&base, &origin.url, Some(&gh));
    let owner = base_environment(&home);
    let repo = repository(&base, &owner);
    let folder = prepare(&base).unwrap();
    std::fs::write(folder.join("hosts.yml"), format!("github.com:\n    oauth_token: {READ_ONLY_TOKEN}\n    user: reader\n")).unwrap();
    assert!(holds_token(&folder));
    let mut agent = owner.clone();
    scope(&mut agent, &folder, true, Some(&gh));
    assert!(!agent.contains_key("GH_TOKEN"), "the read-only login answers, not the placeholder");
    let token = run(gh.to_str().unwrap(), &["auth", "token"], &repo, &agent);
    assert_eq!(String::from_utf8_lossy(&token.stdout).trim(), READ_ONLY_TOKEN);
    // git asks gh for the origin's login, but this gh has a login for github.com alone: the fake origin gets none.
    let pushed = run("git", &["push", origin.url.as_str(), "HEAD:refs/heads/main"], &repo, &agent);
    assert!(!pushed.status.success());
    assert!(origin.seen.lock().unwrap().iter().all(|h| !h.contains("b3duZXI6")), "never the owner's login"); // base64 "owner:"
}

#[test]
fn the_scoping_takes_every_token_and_asker_away_and_appends_to_existing_git_pins() {
    let folder = Path::new("/engine/agent-gh");
    let mut environment: BTreeMap<String, String> = [("GH_TOKEN", "t"), ("GITHUB_TOKEN", "t"), ("GH_ENTERPRISE_TOKEN", "t"),
        ("GITHUB_ENTERPRISE_TOKEN", "t"), ("GIT_ASKPASS", "/a"), ("SSH_ASKPASS", "/a"), ("GIT_SSH", "/s"),
        ("GIT_CONFIG_COUNT", "1"), ("GIT_CONFIG_KEY_0", "core.hooksPath"), ("GIT_CONFIG_VALUE_0", "/dev/null"), ("HOME", "/h")]
        .into_iter().map(|(k, v)| (k.into(), v.into())).collect();
    scope(&mut environment, folder, false, Some(Path::new("/usr/bin/gh")));
    for key in ["GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GIT_ASKPASS", "SSH_ASKPASS", "GIT_SSH"] {
        assert!(!environment.contains_key(key), "{key} must go");
    }
    assert_eq!(environment["GH_TOKEN"], NO_TOKEN);
    assert_eq!(environment["GH_CONFIG_DIR"], "/engine/agent-gh");
    assert_eq!(environment["GIT_TERMINAL_PROMPT"], "0");
    assert_eq!(environment["GIT_SSH_COMMAND"], AGENT_SSH);
    assert_eq!(environment["HOME"], "/h", "the rest stays");
    assert_eq!(environment["GIT_CONFIG_KEY_0"], "core.hooksPath", "an existing pin stays");
    assert_eq!(environment["GIT_CONFIG_COUNT"], "2");
    assert_eq!((environment["GIT_CONFIG_KEY_1"].as_str(), environment["GIT_CONFIG_VALUE_1"].as_str()), ("credential.helper", ""),
        "without a read-only token no helper answers");
}

#[test]
fn an_agents_ssh_offers_no_key_and_no_agent() {
    let Some(ssh) = farcooler_core::programs::find("ssh") else { return };
    let args: Vec<&str> = AGENT_SSH.split(' ').skip(1).collect();
    let output = Command::new(ssh).args(&args).args(["-G", "github.com"]).env_clear().output().unwrap();
    if !output.status.success() { return; } // an ssh too old to print its settings
    let settings = String::from_utf8_lossy(&output.stdout).to_lowercase();
    assert!(settings.lines().any(|l| l == "identityagent none"), "{settings}");
    assert!(settings.lines().filter(|l| l.starts_with("identityfile ")).all(|l| l == "identityfile none"), "{settings}");
    assert!(settings.lines().any(|l| l == "batchmode yes"));
}

#[test]
fn the_agents_folder_is_made_owner_only_and_a_link_is_refused() {
    use std::os::unix::fs::PermissionsExt;
    let base = farcooler_core::scratch::dir("agent-gh-folder");
    let folder = prepare(&base).unwrap();
    assert_eq!(folder.metadata().unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(prepare(&base).unwrap(), folder, "made once, then found");
    let other = farcooler_core::scratch::dir("agent-gh-link");
    std::os::unix::fs::symlink(&base, other.join(FOLDER)).unwrap();
    assert!(prepare(&other).is_err());
}
