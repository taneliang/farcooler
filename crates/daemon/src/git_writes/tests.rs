use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use super::Writes;
use crate::git::{UNSANDBOXED, git};

/// A repository with a commit on `main` and another on `ticket`, whose subject a step chose, and a file of the owner's.
struct Fixture {
    _dir: tempfile::TempDir,
    base: PathBuf,
    ticket: String,
}

const SUBJECT: &str = "touch a-steps-own-line";

async fn ok(cwd: &Path, args: &[&str]) -> String {
    let out = git(cwd, args).await.unwrap();
    assert!(out.ok, "git {args:?}: {}", out.stderr);
    out.stdout.trim().to_string()
}

async fn commit(repo: &Path, file: &str, subject: &str) -> String {
    std::fs::write(repo.join(file), subject).unwrap();
    ok(repo, &["add", file]).await;
    ok(repo, &["commit", "-q", "-m", subject]).await;
    ok(repo, &["rev-parse", "HEAD"]).await
}

impl Fixture {
    async fn new() -> Self {
        assert!(crate::git::git_launch().unwrap().sandbox.is_some(), "this host has no Landlock, so nothing here can be tested");
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let repo = base.join("repo");
        std::fs::create_dir(&repo).unwrap();
        ok(&repo, &["init", "-q", "-b", "main"]).await;
        for (key, value) in [("user.name", "t"), ("user.email", "t@example.com"), ("commit.gpgsign", "false"), ("maintenance.auto", "false")] {
            ok(&repo, &["config", key, value]).await;
        }
        commit(&repo, "a", "base").await;
        ok(&repo, &["checkout", "-q", "-b", "ticket"]).await;
        let ticket = commit(&repo, "b", SUBJECT).await;
        ok(&repo, &["checkout", "-q", "main"]).await;
        std::fs::write(base.join("bashrc"), "# the owner's\n").unwrap();
        Self { _dir: dir, base, ticket }
    }
    fn repo(&self) -> PathBuf { self.base.join("repo") }
    fn tree(&self) -> PathBuf { self.base.join("trees/fold") }
    fn owners(&self) -> String { std::fs::read_to_string(self.base.join("bashrc")).unwrap() }
    /// The fold's own calls, up to its first pick.
    async fn fold(&self) {
        ok(&self.repo(), &["worktree", "add", "--no-checkout", "-b", "wf-x", self.tree().to_str().unwrap(), "main"]).await;
        ok(&self.tree(), &["read-tree", "-u", "-m", "HEAD"]).await;
    }
    /// A step puts a link to the owner's file in the place of `name` in the shared `.git`.
    fn plant(&self, name: &str) {
        let at = self.repo().join(".git").join(name);
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        let _ = std::fs::remove_file(&at);
        symlink(self.base.join("bashrc"), at).unwrap();
    }
}

#[tokio::test]
async fn a_pick_writes_through_no_link_a_step_put_in_a_logs_place() {
    for log in ["logs/refs/heads/wf-x", "worktrees/fold/logs/HEAD"] {
        for confined in [false, true] {
            let f = Fixture::new().await;
            f.fold().await;
            f.plant(log);
            UNSANDBOXED.with(|off| off.set(!confined));
            let picked = git(&f.tree(), &["cherry-pick", "-x", &f.ticket]).await.unwrap();
            UNSANDBOXED.with(|off| off.set(false));
            assert_eq!(f.owners().contains(SUBJECT), !confined, "{log}, confined: {confined}, {}", picked.stderr);
            assert_eq!(picked.ok, !confined, "{log}: {}", picked.stderr);
        }
    }
}

/// Before the branch is there, a link in its log's place would be followed by the `worktree add` that makes it.
#[tokio::test]
async fn a_new_branch_writes_through_no_link_either_and_leaves_no_folder_behind() {
    let f = Fixture::new().await;
    f.plant("logs/refs/heads/wf-x");
    let made = git(&f.repo(), &["worktree", "add", "--no-checkout", "-b", "wf-x", f.tree().to_str().unwrap(), "main"]).await.unwrap();
    assert!(!made.ok);
    assert_eq!(f.owners(), "# the owner's\n");
    assert!(!f.tree().exists(), "the folder made for it is gone, so the next try can make it");
}

#[tokio::test]
async fn a_fold_makes_picks_resets_and_removes_as_before() {
    let f = Fixture::new().await;
    f.fold().await;
    ok(&f.tree(), &["cherry-pick", "-x", &f.ticket]).await;
    assert_eq!(std::fs::read_to_string(f.tree().join("b")).unwrap(), SUBJECT);
    assert_eq!(ok(&f.tree(), &["status", "--porcelain"]).await, "");
    ok(&f.tree(), &["reset", "--hard", "main"]).await;
    assert!(!f.tree().join("b").exists());
    ok(&f.repo(), &["worktree", "remove", "--force", f.tree().to_str().unwrap()]).await;
    assert!(!f.tree().exists());
    ok(&f.repo(), &["branch", "-D", "wf-x"]).await;
    // A path relative to the folder git runs in, and a tree beneath a folder that isn't there yet.
    ok(&f.repo(), &["worktree", "add", "-q", "--detach", "../more/trees/one", "main"]).await;
    assert!(f.base.join("more/trees/one/a").exists());
}

/// The two gits the engine starts with no exec allowlist, as they need a shell or read their input: what they write in
/// the shared repository is kept to it as well.
#[tokio::test]
async fn a_pack_and_a_fetch_the_engine_brings_in_go_through_no_link() {
    let f = Fixture::new().await;
    let (other, owners) = (f.base.join("other"), f.base.join("owners"));
    std::fs::create_dir(&owners).unwrap();
    let run = |cwd: &Path, args: &[&str], confined: bool, input: Option<&Path>| {
        let mut command = std::process::Command::new("git");
        crate::git_guard::strip_inherited(&mut command);
        command.current_dir(cwd).args(args);
        if let Some(input) = input { command.stdin(std::fs::File::open(input).unwrap()); }
        let writes = Writes::of(cwd, args);
        if confined { writes.confine(&mut command).unwrap(); }
        command.output().unwrap()
    };
    assert!(run(&f.base, &["clone", "-q", "repo", "other"], false, None).status.success());
    std::fs::write(other.join("c"), "c").unwrap();
    assert!(run(&other, &["add", "c"], false, None).status.success());
    let commit = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "c"];
    assert!(run(&other, &commit, false, None).status.success());
    assert!(run(&other, &["repack", "-q", "-a", "-d"], false, None).status.success());
    let pack = std::fs::read_dir(other.join(".git/objects/pack")).unwrap().map(|entry| entry.unwrap().path())
        .find(|path| path.extension().is_some_and(|kind| kind == "pack")).unwrap();

    // As it should be, both work.
    let fetch = ["fetch", "-q", other.to_str().unwrap(), "+main:refs/farcooler/base/x"];
    let fetched = run(&f.repo(), &fetch, true, None);
    assert!(fetched.status.success(), "{}", String::from_utf8_lossy(&fetched.stderr));
    let indexed = run(&f.repo(), &["index-pack", "--stdin"], true, Some(&pack));
    assert!(indexed.status.success(), "{}", String::from_utf8_lossy(&indexed.stderr));

    f.plant("FETCH_HEAD");
    let packs = f.repo().join(".git/objects/pack");
    std::fs::remove_dir_all(&packs).unwrap();
    symlink(&owners, &packs).unwrap();
    for confined in [true, false] {
        run(&f.repo(), &fetch, confined, None);
        run(&f.repo(), &["index-pack", "--stdin"], confined, Some(&pack));
        let wrote = f.owners() != "# the owner's\n";
        let packed = std::fs::read_dir(&owners).unwrap().count() > 0;
        assert_eq!((wrote, packed), (!confined, !confined), "confined: {confined}");
    }
}

/// A step writes its tree's `.git` file, so what that names is granted only where it could write in any case.
#[tokio::test]
async fn a_tree_that_names_another_folder_as_its_repository_is_granted_nothing_there() {
    let f = Fixture::new().await;
    f.fold().await;
    let granted = |cwd: &Path| Writes::of(cwd, &["reset", "--hard"]).folders.len();
    assert_eq!(granted(&f.tree()), 2, "its repository, and the tree");

    // The home folder, made to look like a repository that has this tree.
    let home = f.base.join("home");
    for folder in ["objects", "refs", "worktrees/x"] { std::fs::create_dir_all(home.join(folder)).unwrap(); }
    std::fs::write(home.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    std::fs::write(home.join("worktrees/x/HEAD"), "ref: refs/heads/main\n").unwrap();
    std::fs::write(home.join("worktrees/x/commondir"), "../..\n").unwrap();
    std::fs::write(home.join("worktrees/x/gitdir"), format!("{}\n", f.tree().join(".git").display())).unwrap();
    let names = |git_dir: &Path| std::fs::write(f.tree().join(".git"), format!("gitdir: {}\n", git_dir.display())).unwrap();
    names(&home.join("worktrees/x"));
    assert!(git(&f.tree(), &["rev-parse", "HEAD"]).await.is_ok());
    assert_eq!(granted(&f.tree()), 0, "a folder that is no .git");

    // Another repository's own, which has no such tree.
    names(&f.repo().join(".git"));
    assert_eq!(granted(&f.tree()), 0, "a repository that doesn't record the tree");
    std::fs::remove_file(f.tree().join(".git")).unwrap();
    symlink(f.repo().join(".git"), f.tree().join(".git")).unwrap();
    assert_eq!(granted(&f.tree()), 0, "a link");
}

/// What a link in a tree's place leads to, or a repository a step made around it, is no tree of the daemon's.
#[tokio::test]
async fn a_tree_that_holds_what_steps_cant_reach_is_not_granted() {
    let f = Fixture::new().await;
    f.fold().await;
    let granted = |cwd: &Path, args: &[&str]| Writes::of(cwd, args).folders.len();
    let reset = ["reset", "--hard"];
    assert_eq!(granted(&f.tree(), &["-c", "a=b", "status"]), 1, "one that writes no file of the tree's");
    let link = f.base.join("link");
    symlink(f.tree(), &link).unwrap();
    assert_eq!(granted(&link, &reset), 2, "the owner keeps worktrees behind a link too");
    super::keep_from_gits(Vec::new(), vec![f.tree().join("bin")]);
    assert_eq!((granted(&f.tree(), &reset), granted(&link, &reset)), (2, 1), "a folder on the PATH, only through a link");
    super::keep_from_gits(vec![f.tree().join("config/gh")], Vec::new());
    assert_eq!(granted(&f.tree(), &reset), 1, "its repository alone");

    // The folder of a bare repository that a step made around the owner's things, by name.
    let around = f.base.join("around");
    for folder in ["objects", "refs", "own"] { std::fs::create_dir_all(around.join(folder)).unwrap(); }
    std::fs::write(around.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    assert_eq!(granted(&around, &["update-ref"]), 1);
    super::keep_from_gits(vec![around.join("own")], Vec::new());
    assert_eq!(granted(&around, &["update-ref"]), 0);
}

/// `worktree repair` writes the `.git` file of each worktree the repository records, those it isn't given included, and
/// a step may have written the record.
#[tokio::test]
async fn a_repair_writes_each_recorded_worktree_and_nothing_a_forged_record_names() {
    let f = Fixture::new().await;
    f.fold().await;
    let other = f.base.join("trees/other");
    ok(&f.repo(), &["worktree", "add", "-q", "--detach", other.to_str().unwrap(), "main"]).await;
    let moved = f.base.join("moved");
    std::fs::rename(f.repo(), &moved).unwrap();
    ok(&moved, &["worktree", "repair", f.tree().to_str().unwrap()]).await;
    for tree in [f.tree(), other] { assert_eq!(ok(&tree, &["rev-parse", "--is-inside-work-tree"]).await, "true"); }

    // One that names a folder with no such file, and one whose `.git` is a link to a file of the owner's.
    let (bare, led) = (f.base.join("autostart"), f.base.join("led"));
    for (name, at) in [("bare", &bare), ("led", &led)] {
        std::fs::create_dir(at).unwrap();
        let record = moved.join(".git/worktrees").join(name);
        std::fs::create_dir(&record).unwrap();
        std::fs::write(record.join("gitdir"), format!("{}\n", at.join(".git").display())).unwrap();
        std::fs::write(record.join("commondir"), "../..\n").unwrap();
        std::fs::write(record.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    }
    symlink(f.base.join("bashrc"), led.join(".git")).unwrap();
    let _ = git(&moved, &["worktree", "repair"]).await.unwrap();
    assert_eq!(f.owners(), "# the owner's\n");
    assert_eq!(std::fs::read_dir(&bare).unwrap().count(), 0);
}

/// Some keep a bare clone in `.bare` with their worktrees beside it.
#[tokio::test]
async fn a_repository_by_another_name_is_written_once_it_is_on_record() {
    let f = Fixture::new().await;
    let base = f.base.join("project");
    std::fs::create_dir(&base).unwrap();
    std::fs::rename(f.repo().join(".git"), base.join(".bare")).unwrap();
    std::fs::write(base.join(".git"), "gitdir: ./.bare\n").unwrap();
    let tree = base.join("one");
    let add = ["worktree", "add", "-q", "-b", "one", tree.to_str().unwrap(), "main"];
    assert!(!git(&base, &add).await.unwrap().ok, "any folder could be made to look like one");
    super::on_record(&base.join(".bare"));
    ok(&base, &add).await;
    ok(&tree, &["cherry-pick", &f.ticket]).await;
    ok(&tree, &["reset", "--hard", "main"]).await;
    ok(&base, &["worktree", "remove", tree.to_str().unwrap()]).await;
}

/// The owner keeps the repository on another disk, with `.git` a link to it. The folder it leads to is written once it is
/// on record, and nothing else a link can lead to is.
#[tokio::test]
async fn a_repository_whose_git_folder_is_a_link_is_written_once_it_is_on_record() {
    let f = Fixture::new().await;
    let (repo, dot_git, store) = (f.repo(), f.repo().join(".git"), f.base.join("store.git"));
    std::fs::rename(&dot_git, &store).unwrap();
    symlink(&store, &dot_git).unwrap();
    let answered = crate::git::validate_repository(&repo).await.unwrap();
    assert_eq!(answered, store);
    let tree = f.tree();
    let add = ["worktree", "add", "-q", "-b", "one", tree.to_str().unwrap(), "main"];
    assert!(!git(&repo, &add).await.unwrap().ok, "a step could link its tree to any folder made to look like one");
    assert!(!tree.exists());

    super::on_record(&answered);
    std::fs::create_dir_all(tree.parent().unwrap()).unwrap();
    crate::git::create_worktree(&repo, "one", "main", &tree).await.unwrap();
    ok(&tree, &["cherry-pick", &f.ticket]).await;
    ok(&tree, &["reset", "--hard", "main"]).await;
    ok(&repo, &["worktree", "remove", tree.to_str().unwrap()]).await;
    ok(&repo, &["reset", "--hard", "ticket"]).await;
    // A link inside it is followed no more than in any other.
    std::fs::remove_file(store.join("logs/HEAD")).unwrap();
    symlink(f.base.join("bashrc"), store.join("logs/HEAD")).unwrap();
    assert!(!git(&repo, &["reset", "--hard", "main~0"]).await.unwrap().ok);
    assert_eq!(f.owners(), "# the owner's\n");

    // To another checkout's own `.git`, which is on record as any repository of the owner's is, and to nothing.
    let log = f.base.join("log");
    let granted = || {
        let to = std::sync::Mutex::new(std::fs::File::create(&log).unwrap());
        let _logging = tracing::subscriber::set_default(tracing_subscriber::fmt().with_writer(to).with_ansi(false).finish());
        // Another test's thread may have reached these callsites first, with no subscriber.
        tracing::callsite::rebuild_interest_cache();
        Writes::of(&repo, &["reset", "--hard"]).folders.len()
    };
    let said = || std::fs::read_to_string(&log).unwrap();
    assert_eq!(granted(), 2, "the store, and the checkout");
    let other = f.base.join("other/.git");
    std::fs::create_dir(other.parent().unwrap()).unwrap();
    std::fs::rename(&store, &other).unwrap();
    super::on_record(&other);
    assert_eq!(granted(), 0, "it leads nowhere");
    assert!(said().contains("git may not write in this repository"), "{}", said());
    std::fs::remove_file(&dot_git).unwrap();
    symlink(&other, &dot_git).unwrap();
    assert_eq!(granted(), 0, "that is the other checkout's");
    assert!(said().contains("a link to another folder's .git"), "{}", said());
    assert_eq!(Writes::of(other.parent().unwrap(), &["reset", "--hard"]).folders.len(), 2);
}

/// The repository on one filesystem and its worktree on another. `/dev/shm` is one of its own on any Linux.
#[tokio::test]
async fn a_repository_and_its_worktree_may_be_on_different_disks() {
    use std::os::unix::fs::MetadataExt;
    let f = Fixture::new().await;
    let away = tempfile::tempdir_in("/dev/shm").unwrap();
    let away = away.path().canonicalize().unwrap();
    let disk = |path: &Path| std::fs::metadata(path).unwrap().dev();
    // Where the temp folder is on the same one, there is nothing to tell apart here.
    if disk(&away) == disk(&f.base) { eprintln!("SKIPPED: the temp folder is on /dev/shm"); return; }
    let tree = away.join("tree");
    ok(&f.repo(), &["worktree", "add", "-q", "-b", "wf-x", tree.to_str().unwrap(), "main"]).await;
    ok(&tree, &["cherry-pick", &f.ticket]).await;
    ok(&tree, &["reset", "--hard", "main"]).await;
    ok(&f.repo(), &["worktree", "remove", tree.to_str().unwrap()]).await;
    assert!(!tree.exists());

    // And all of the repository there.
    let copied = std::process::Command::new("cp").arg("-a").arg(f.repo()).arg(&away).status().unwrap();
    assert!(copied.success());
    let repo = away.join("repo");
    ok(&repo, &["checkout", "-q", "-b", "wf-y"]).await;
    ok(&repo, &["cherry-pick", &f.ticket]).await;
}

/// Beneath a folder that can be entered and not listed, as `/home` may be, and with that folder the one a worktree is in.
#[tokio::test]
async fn a_worktree_may_be_in_a_folder_that_cant_be_listed() {
    use std::os::unix::fs::PermissionsExt;
    let f = Fixture::new().await;
    let closed = f.base.join("trees");
    std::fs::create_dir(&closed).unwrap();
    let mode = |mode| std::fs::set_permissions(&closed, std::fs::Permissions::from_mode(mode)).unwrap();
    mode(0o311);
    f.fold().await;
    ok(&f.tree(), &["cherry-pick", "-x", &f.ticket]).await;
    ok(&f.repo(), &["worktree", "remove", "--force", f.tree().to_str().unwrap()]).await;
    mode(0o755);
    assert!(!f.tree().exists());
}

/// A kernel before 6.2 has fewer rights to refuse. What it has still closes this, and ordinary work goes on.
#[tokio::test]
async fn an_older_kernel_still_keeps_a_pick_to_its_repository_and_one_without_landlock_runs_git() {
    use crate::git_sandbox::ABI_HERE;
    for abi in [1, 2] {
        let f = Fixture::new().await;
        ABI_HERE.with(|here| here.set(Some(abi)));
        f.fold().await;
        ok(&f.tree(), &["cherry-pick", "-x", &f.ticket]).await;
        ok(&f.tree(), &["reset", "--hard", "main"]).await;
        f.plant("logs/refs/heads/wf-x");
        assert!(!git(&f.tree(), &["cherry-pick", "-x", &f.ticket]).await.unwrap().ok, "{abi}");
        assert_eq!(f.owners(), "# the owner's\n", "{abi}");
        ABI_HERE.with(|here| here.set(None));
    }
    let f = Fixture::new().await;
    ABI_HERE.with(|here| here.set(Some(0)));
    let mut command = std::process::Command::new("git");
    Writes::none().confine(&mut command).unwrap();
    assert!(command.arg("-C").arg(f.repo()).args(["tag", "made"]).status().unwrap().success());
    ABI_HERE.with(|here| here.set(None));
}

/// A push to a repository on this machine: what receives it is held to the two, unless that repository has hooks.
#[tokio::test]
async fn a_push_on_this_machine_writes_through_no_link_in_the_repository_it_goes_to() {
    let f = Fixture::new().await;
    let to = f.base.join("landing.git");
    let mut command = std::process::Command::new("git");
    assert!(command.args(["clone", "-q", "--bare"]).args([&f.repo(), &to]).status().unwrap().success());
    std::fs::create_dir_all(to.join("logs/refs/heads")).unwrap();
    symlink(f.base.join("bashrc"), to.join("logs/refs/heads/main")).unwrap();
    let push = |held: bool| {
        let mut command = std::process::Command::new("git");
        crate::git_guard::strip_inherited(&mut command);
        command.env("GIT_CONFIG_GLOBAL", "/dev/null").env("GIT_COMMITTER_NAME", "t").env("GIT_COMMITTER_EMAIL", "t@example.com")
            .current_dir(f.repo()).args(["push", "-q"]).arg(&to).arg(format!("{}:refs/heads/main", f.ticket));
        if held { Writes::push(Writes::of(&f.repo(), &["push"]), &to).expect("it has no hooks").confine(&mut command).unwrap(); }
        command.output().unwrap()
    };
    // In a step's view, or on an old kernel, a push can't be held and says so.
    if !crate::git_sandbox::moves_between_folders() {
        assert!(Writes::push(Writes::none(), &to).is_none());
        eprintln!("SKIPPED: a sandbox around this test refuses every move between folders");
        return;
    }
    let refused = push(true);
    assert_eq!(f.owners(), "# the owner's\n");
    assert!(String::from_utf8_lossy(&refused.stderr).contains("logs/refs/heads/main"), "the log alone is refused: {refused:?}");
    // With no link in the way it lands.
    let log = to.join("logs/refs/heads/main");
    std::fs::remove_file(&log).unwrap();
    let pushed = push(true);
    assert!(pushed.status.success(), "{}", String::from_utf8_lossy(&pushed.stderr));
    let back = std::process::Command::new("git").arg("-C").arg(&to).args(["update-ref", "refs/heads/main", "main~1"]).status().unwrap();
    assert!(back.success());
    symlink(f.base.join("bashrc"), &log).unwrap();
    push(false);
    assert_ne!(f.owners(), "# the owner's\n", "the control: without the limit the link is followed");

    // And with a hook there is no limit to break it with.
    std::fs::create_dir_all(to.join("hooks")).unwrap();
    std::fs::write(to.join("hooks/post-receive.sample"), "").unwrap();
    assert!(Writes::push(Writes::none(), &to).is_some());
    std::fs::write(to.join("hooks/post-receive"), "").unwrap();
    assert!(Writes::push(Writes::none(), &to).is_none());
}

/// The owner's pull request remote may be a path through a link, to another disk say, and any path git finds a repository
/// from (ov-2188). Nothing here moves a file between folders, so it is shown in a step's view too.
#[tokio::test]
async fn a_push_is_granted_the_repository_its_path_leads_to_through_a_link_or_as_git_finds_it() {
    let f = Fixture::new().await;
    let disk = f.base.join("disk");
    std::fs::create_dir(&disk).unwrap();
    let bare = disk.join("remote.git");
    let cloned = std::process::Command::new("git").args(["clone", "-q", "--bare"]).args([&f.repo(), &bare]).status().unwrap();
    assert!(cloned.success());
    symlink(&disk, f.base.join("link")).unwrap();
    symlink(f.repo(), disk.join("checkout")).unwrap();
    f.fold().await;
    let link = f.base.join("link");
    let common = f.repo().join(".git");
    for (to, at, folders) in [(bare.clone(), &bare, 1), (link.join("remote.git"), &bare, 1), (link.join("remote.git/"), &bare, 1),
        (link.join("remote"), &bare, 1), (link.join("checkout"), &common, 2), (f.tree(), &common, 2)] {
        assert_eq!(super::receiver(&to).as_ref(), Some(at), "{to:?}");
        let writes = Writes::none().and_receiver(&to, Some(at));
        assert_eq!(writes.folders.len(), folders, "{to:?}");
        let mut made = std::process::Command::new("mkdir");
        made.arg(at.join("objects/incoming"));
        writes.confine(&mut made).unwrap();
        assert!(made.status().unwrap().success(), "{to:?}");
        std::fs::remove_dir(at.join("objects/incoming")).unwrap();
    }
    // Neither a folder that is no repository nor one that isn't there.
    for to in [disk, f.base.join("gone")] {
        assert_eq!(super::receiver(&to), None);
        assert!(Writes::none().and_receiver(&to, None).folders.is_empty());
    }
    // Its hooks are looked for where it is.
    std::fs::write(bare.join("hooks/post-receive"), "").unwrap();
    assert!(Writes::push(Writes::none(), &link.join("remote")).is_none());
}
