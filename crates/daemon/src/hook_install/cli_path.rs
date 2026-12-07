//! Which CLI the hooks this runner writes run.

/// The path this binary was launched as, resolved the same way the shim's
/// own command line is (`service::cli_binary`), so a hooks file and a pane
/// command never disagree about which CLI they mean.
pub(crate) fn binary_path() -> String {
    #[cfg(test)]
    if let Some(exe) = LAUNCHED_AS.with(|exe| exe.borrow().clone()) {
        // A test's installs are canary's (`INSTALLS_UNDER`), whatever channel the test binary is, so a release's
        // `farcooler-canary` is found beside its daemon as a canary daemon finds it.
        let canary = exe.with_file_name("farcooler-canary");
        let cli = if super::native_host::INSTALLS_UNDER.with(|under| under.borrow().is_some()) && canary.exists() {
            canary.display().to_string()
        } else { crate::service::cli_binary(Some(&exe)) };
        return super::native_host::through_current(cli);
    }
    super::native_host::through_current(crate::service::cli_binary(std::env::current_exe().ok().as_deref()))
}

#[cfg(test)]
thread_local! {
    /// The daemon executable path this test thread's `binary_path` resolves from, in place of the test binary's own:
    /// how a test writes the very bytes a daemon launched as that path writes (ov-1647).
    pub(crate) static LAUNCHED_AS: std::cell::RefCell<Option<std::path::PathBuf>> = const { std::cell::RefCell::new(None) };
}
