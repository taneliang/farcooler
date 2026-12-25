//! The iPhone apps an app host's passkeys work in (ov-2053), as the ids Apple
//! attests them by (ov-2167): `<team>.<bundle id>`.
//!
//! **One list, two readers**: `services/web/src/apple-apps.json`. The app host
//! serves it to Apple (services/web, `apple-association.ts`), and a runner
//! takes an App Attest proof only from an app on it.

/// The owner's Apple team: `TEAM` in `apple-association.ts`, which a test here
/// compares.
const TEAM: &str = "H6A2TRW47J";

const APPS_JSON: &str = include_str!("../../../services/web/src/apple-apps.json");

#[derive(serde::Deserialize)]
struct Apps {
    hosts: std::collections::BTreeMap<String, Vec<String>>,
}

/// The app ids listed for `app_host`. A list that doesn't read names none.
pub fn app_ids(app_host: &str) -> Vec<String> {
    let Ok(apps) = serde_json::from_str::<Apps>(APPS_JSON) else { return Vec::new() };
    apps.hosts.get(app_host).into_iter().flatten().map(|bundle| format!("{TEAM}.{bundle}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hosts_apps_are_its_own_and_the_team_is_the_web_apps() {
        assert_eq!(app_ids(crate::Channel::Canary.app_host()), ["H6A2TRW47J.com.farcooler.ios.canary"]);
        assert_eq!(app_ids("example.com"), Vec::<String>::new());
        let web = include_str!("../../../services/web/src/apple-association.ts");
        assert!(web.contains(&format!("TEAM: string | null = '{TEAM}'")), "the web app's team is another");
    }
}
