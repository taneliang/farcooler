/// Local pure bridge; the authenticated transport adapter must supply trusted capabilities.
/// Uses the same versioned response and stable error enum as C/JNI, with no JS reducer.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = workflowPresentation))]
pub fn presentation(request: &str) -> String {
    farcooler_client::workflow_presentation::json(request)
}

/// The Engine view's own words (ov-1486), for before its first read and while offline.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = engineWords))]
pub fn engine_words() -> String {
    serde_json::to_string(&farcooler_client::engine_page::words()).expect("words serialize")
}

/// The plan's view model (ov-1016): the same pure function the phones and the
/// Mac call, so the browser sorts and words the plan with no copy of its own.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = planView))]
pub fn plan_view(request: &str) -> String {
    farcooler_client::plan_view::json(request)
}

/// Account-owned recovery copy presentation from the shared client.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = recoveryView))]
pub fn recovery_view(count: usize, current: bool) -> String {
    farcooler_client::recovery_view::view(count, current).to_string()
}

/// The Account sheet's words and rows (ov-1549), from the relay's
/// `account/web/overview` answer as JSON (`null` before it has one), this
/// browser's key fingerprint (empty for none) and the time now.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = accountView))]
pub fn account_view(overview: &str, here: &str, now_ms: f64) -> String {
    let overview = serde_json::from_str(overview).unwrap_or(serde_json::Value::Null);
    farcooler_client::account_view::view(&overview, (!here.is_empty()).then_some(here), now_ms as i64).to_string()
}

/// Needs You's pure cross-runner presenter, shared with the native view-model bridge.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = needsYouView))]
pub fn needs_you_view(request: &str) -> String {
    farcooler_client::needs_you_view::json(request)
}

#[cfg(test)]
mod needs_you_tests {
    #[test]
    fn wasm_entry_matches_native_view_model_envelope() {
        let request = include_str!("../../../test/fixtures/needs-you-aggregate.json");
        assert_eq!(super::needs_you_view(request), farcooler_client::plan_view::json(request));
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = workspaceLayout))]
pub fn workspace_layout(request: &str) -> String {
    farcooler_client::workspace_layout::json(request)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = workspacePageAvailable))]
pub fn workspace_page_available(page: &str, workspace: bool, ticket: bool) -> bool {
    farcooler_client::workspace_layout::page_available(page, workspace, ticket)
}

/// Glacier's frame (ov-1742): every word it draws, as JSON.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierWords))]
pub fn glacier_words() -> String {
    farcooler_client::glacier_shell::words().to_string()
}

/// The sidebar's Agents list as `Changes`, from `{workspace, terminals, needs}`.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierAgents))]
pub fn glacier_agents(request: &str) -> String {
    farcooler_client::glacier_shell::agents_json(request)
}

/// Glacier's Board (ov-1756): its rows as `Changes` from `{today, summaries,
/// drop}`, a row's short age, and the Board's own words as JSON.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierBoard))]
pub fn glacier_board(request: &str) -> String {
    farcooler_client::glacier_board::tickets_json(request)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierAge))]
pub fn glacier_age(at: f64, now: f64) -> String {
    farcooler_client::glacier_board::age(at as i64, now as i64)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierBoardWords))]
pub fn glacier_board_words() -> String {
    farcooler_client::glacier_board::words().to_string()
}

/// The ticket page's own words, as JSON (ov-1757).
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierTicketWords))]
pub fn glacier_ticket_words() -> String {
    farcooler_client::glacier_ticket::words().to_string()
}

/// Which reads make up each of the Board's tabs (`glacier_board::reads`).
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierBoardReads))]
pub fn glacier_board_reads() -> String {
    farcooler_client::glacier_board::reads().to_string()
}

/// Glacier's Landings page (ov-1759): its rows, and the thread's lines, as `Changes` from `{workspace, today,
/// landings}`, and the page's own words as JSON. The reads and actions are `workflow_call`'s `landing.*`.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierLandings))]
pub fn glacier_landings(request: &str) -> String {
    farcooler_client::glacier_landings::landings_json(request)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierLandingsWords))]
pub fn glacier_landings_words() -> String {
    farcooler_client::glacier_landings::words().to_string()
}

/// Glacier's Plan (ov-1758): its sections' heads and rows as `Changes` from what `workflow_call`'s `plan.sections`
/// answered, and the page's own words as JSON.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierPlan))]
pub fn glacier_plan(request: &str) -> String {
    farcooler_client::glacier_plan::plan_json(request)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierPlanWords))]
pub fn glacier_plan_words() -> String {
    farcooler_client::glacier_plan::words().to_string()
}

/// The Needs you rows as `Changes`, from `needs_you.list`.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierNeeds))]
pub fn glacier_needs(list: &str) -> String {
    farcooler_client::glacier_shell::needs_json(list)
}

/// A page of an agent's rows (`agentRows`' JSON) as the orchestrator pane's
/// `{changes, more, after}` (ov-1743).
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierRows))]
pub fn glacier_rows(page: &str, thread: &str) -> String {
    farcooler_client::glacier_thread::page_json(page, thread)
}

/// `agentRowsFollow`'s JSON as `{changes, after}`, or `null` when the thread
/// is to be read again (a new projection, or the runner can't say).
#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen(js_name = glacierRowsFollow))]
pub fn glacier_rows_follow(answer: &str, thread: &str, epoch: f64) -> String {
    farcooler_client::glacier_thread::follow_json(answer, thread, epoch)
}
