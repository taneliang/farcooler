//! The rules a `route` step pins: which route a ticket takes, by the paths it changes (ov-959).
//!
//! The step is generic: it reads the paths, applies rules the definition carries, and answers with a
//! label that the definition routes. The labels are the landing routes (`push`, `ask`, `pull_request`), or, when the
//! rules name `labels`, the definition's own: a `design` review only some tickets take (ov-1921).
use farcooler_core::charter_landing::{glob_matches, Route};
use serde::{Deserialize, Serialize};

/// The most rules one step carries, and the longest argument it may pin.
pub const MAX_RULES: usize = 32;
/// The most labels of its own one step answers.
pub const MAX_LABELS: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PathRules {
    pub default: String,
    /// First match wins, per file.
    pub rules: Vec<(String, String)>,
    /// Labels of the definition's own, least careful first, in place of the landing routes. A ticket answers its most
    /// careful file's. Empty: the landing routes, as before.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub labels: Vec<String>,
}

/// The label a route answers with. `pull_request` is a route no definition can take yet, so the step
/// answers `rejected` for it and the run ends instead of landing the wrong way.
pub fn label(route: Route) -> &'static str {
    match route { Route::Push => "push", Route::Ask => "ask", Route::PullRequest => "pull_request" }
}
fn parse(label: &str) -> Option<Route> {
    match label { "push" => Some(Route::Push), "ask" => Some(Route::Ask), "pull_request" => Some(Route::PullRequest), _ => None }
}
fn care(route: Route) -> u8 { match route { Route::Push => 0, Route::PullRequest => 1, Route::Ask => 2 } }
/// A label of a definition's own: a plain word, and never one every step already answers with a meaning of its own.
fn own_label(label: &str) -> bool {
    !matches!(label, "passed" | "rejected") && (1..=32).contains(&label.len())
        && label.starts_with(|c: char| c.is_ascii_lowercase())
        && label.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

impl PathRules {
    #[cfg(test)]
    fn new(default: Route, rules: &[(String, Route)]) -> Self {
        Self { default: label(default).into(), rules: rules.iter().map(|(g, r)| (g.clone(), label(*r).into())).collect(), labels: vec![] }
    }
    /// The text a step pins as its argument.
    pub fn argument(&self) -> String { serde_json::to_string(self).expect("rules serialize") }
    /// Rules a step may pin: readable, bounded, with a real label on each.
    pub fn read(argument: &str) -> Option<Self> {
        let rules: Self = serde_json::from_str(argument).ok()?;
        let own = &rules.labels;
        let distinct = own.iter().collect::<std::collections::BTreeSet<_>>().len() == own.len();
        let known = |label: &str| if own.is_empty() { parse(label).is_some() } else { own.iter().any(|l| l == label) };
        let sound = rules.rules.len() <= MAX_RULES && known(&rules.default)
            && (own.is_empty() || (own.len() >= 2 && own.len() <= MAX_LABELS && distinct && own.iter().all(|l| own_label(l))))
            && rules.rules.iter().all(|(glob, route)| !glob.is_empty() && glob.len() <= 256 && known(route));
        sound.then_some(rules)
    }
    /// What a ticket that changes `paths` answers: the label the step's routes take, and the route its fact records.
    /// A landing route no definition can take yet (`pull_request`) answers `rejected`, which ends the run.
    pub fn answer(&self, paths: &[String]) -> (String, String) {
        if self.labels.is_empty() {
            let route = self.route_of(paths);
            let answer = match route { Route::PullRequest => "rejected", other => label(other) };
            return (answer.into(), label(route).into());
        }
        let care = |label: &str| self.labels.iter().position(|l| l == label).unwrap_or(0);
        let of_file = |path: &String| self.rules.iter().find(|(glob, _)| glob_matches(glob, path)).map_or(&self.default, |(_, l)| l);
        let label = paths.iter().map(of_file).max_by_key(|l| care(l)).unwrap_or(&self.default);
        (label.clone(), label.clone())
    }
    /// The route of a ticket that changes `paths`: its most careful file's, each file taking the first rule
    /// that matches it. A ticket that changes nothing takes the default.
    pub fn route_of(&self, paths: &[String]) -> Route {
        let default = parse(&self.default).unwrap_or(Route::Ask);
        let route_of_file = |path: &str| self.rules.iter().find(|(glob, _)| glob_matches(glob, path))
            .and_then(|(_, route)| parse(route)).unwrap_or(default);
        paths.iter().map(|p| route_of_file(p)).max_by_key(|r| care(*r)).unwrap_or(default)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rules() -> PathRules { PathRules::new(Route::Push, &[("services/site/**".into(), Route::Ask), ("docs/**".into(), Route::Push)]) }
    fn paths(list: &[&str]) -> Vec<String> { list.iter().map(|p| p.to_string()).collect() }

    #[test]
    fn a_ticket_takes_its_most_careful_files_route() {
        let r = rules();
        assert_eq!(r.route_of(&paths(&["src/a.rs", "docs/b.md"])), Route::Push);
        assert_eq!(r.route_of(&paths(&["src/a.rs", "services/site/index.html"])), Route::Ask);
        assert_eq!(r.route_of(&[]), Route::Push, "no change takes the default");
    }
    #[test]
    fn the_first_matching_rule_decides_a_file() {
        let r = PathRules::new(Route::Ask, &[("docs/**".into(), Route::Push), ("**".into(), Route::Ask)]);
        assert_eq!(r.route_of(&paths(&["docs/a.md"])), Route::Push);
        assert_eq!(r.route_of(&paths(&["docs/a.md", "src/x"])), Route::Ask);
    }
    #[test]
    fn the_pinned_text_round_trips_and_a_bad_one_is_refused() {
        let r = rules();
        assert_eq!(PathRules::read(&r.argument()), Some(r));
        for bad in ["", "push", r#"{"default":"fly","rules":[]}"#, r#"{"default":"push","rules":[["","ask"]]}"#,
            r#"{"default":"push","rules":[["a","nope"]]}"#, r#"{"default":"push","rules":[],"extra":1}"#] {
            assert_eq!(PathRules::read(bad), None, "{bad}");
        }
        let many = PathRules { default: "push".into(), rules: (0..=MAX_RULES).map(|i| (format!("d{i}/**"), "ask".into())).collect(), labels: vec![] };
        assert_eq!(PathRules::read(&many.argument()), None);
    }
    fn design() -> PathRules {
        PathRules::read(r#"{"default":"skip","labels":["skip","design"],"rules":[["**/*.test.ts","skip"],["services/web/src/client/**","design"]]}"#).unwrap()
    }
    #[test]
    fn labels_of_the_definitions_own_answer_the_most_careful_files() {
        let r = design();
        let answer = |list: &[&str]| r.answer(&paths(list)).0;
        assert_eq!(answer(&["services/web/src/client/glacier/screens/Plan.tsx"]), "design");
        assert_eq!(answer(&["crates/daemon/src/a.rs", "services/web/src/client/tokens.css"]), "design", "one UI file is enough");
        assert_eq!(answer(&["services/web/src/client/plan.test.ts"]), "skip", "the first matching rule decides a file");
        assert_eq!(answer(&["crates/daemon/src/a.rs"]), "skip");
        assert_eq!(answer(&[]), "skip", "no change takes the default");
        // The landing routes answer as before, and the route their fact records.
        assert_eq!(rules().answer(&paths(&["services/site/a.html"])), ("ask".into(), "ask".into()));
        let pr = PathRules::new(Route::Push, &[("x/**".into(), Route::PullRequest)]);
        assert_eq!(pr.answer(&paths(&["x/a"])), ("rejected".into(), "pull_request".into()));
    }
    #[test]
    fn labels_of_the_definitions_own_are_plain_distinct_and_never_the_ones_every_step_has() {
        assert_eq!(PathRules::read(&design().argument()), Some(design()));
        assert!(!rules().argument().contains("labels"), "the landing routes pin the same text as before");
        for bad in [
            r#"{"default":"skip","labels":["skip"],"rules":[]}"#,
            r#"{"default":"skip","labels":["skip","skip"],"rules":[]}"#,
            r#"{"default":"skip","labels":["skip","passed"],"rules":[]}"#,
            r#"{"default":"skip","labels":["skip","rejected"],"rules":[]}"#,
            r#"{"default":"skip","labels":["skip","Design"],"rules":[]}"#,
            r#"{"default":"skip","labels":["skip","de sign"],"rules":[]}"#,
            r#"{"default":"push","labels":["skip","design"],"rules":[]}"#,
            r#"{"default":"skip","labels":["skip","design"],"rules":[["a/**","ask"]]}"#,
            r#"{"default":"skip","labels":["a","b","c","d","e","f","g","h","skip"],"rules":[]}"#,
        ] {
            assert_eq!(PathRules::read(bad), None, "{bad}");
        }
    }
}
