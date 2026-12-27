//! The Landings page's reads and a person's actions over one session (ov-1759): `landing.list` a page at a time, and
//! the repairs and Retry of one landing (`landing_repairs`).
use farcooler_protocol::capability;
use uuid::Uuid;

use super::*;
use crate::engine_page::{self as page, Outcome};
use crate::landing_repairs::{self as repairs, Press, Repair, Retry};

fn protocol(message: &str) -> SessionError { SessionError::Protocol(message.into()) }
fn stale(reply: &serde_json::Value) -> bool { reply.pointer("/receipt/result/Err").and_then(|e| e.as_str()) == Some("Stale") }

impl Session {
    /// A page of landings as the page reads them: `{landings: [landing_entry_json], next}`. A runner without
    /// `landing.list` has none to show.
    async fn landing_page(&self, workspace: Uuid, before: Option<String>, limit: u32) -> Result<serde_json::Value, SessionError> {
        if !self.can(capability::LANDING_LIST) { return Ok(json!({ "landings": [], "next": null })); }
        let list = self.landing_list(workspace, before, limit).await?;
        Ok(json!({ "landings": list.landings.iter().map(crate::plan_json::landing_entry_json).collect::<Vec<_>>(), "next": list.next_before }))
    }

    /// What the ⋯ menu of `landing` offers now. `failed` is whether the page shows it as failed.
    async fn landing_repairs(&self, workspace: Uuid, landing: Uuid, failed: bool) -> Result<Vec<Repair>, SessionError> {
        if !self.can(capability::WORKFLOW_COMMANDS) { return Ok(Vec::new()); }
        repairs::repairs(workspace, &self.engine_state(workspace).await?, landing, failed && self.can(capability::LANDING_CLOSE))
    }

    async fn landing_repair(&self, workspace: Uuid, landing: Uuid, press: Press) -> Result<Outcome, SessionError> {
        match press.selection() {
            Ok(selection) => self.engine_act(workspace, selection).await,
            Err(reason) => self.landing_close(workspace, landing, reason.as_deref().unwrap_or_default().trim()).await,
        }
    }

    /// `landing.close` (ov-1891), as the person at this client.
    async fn landing_close(&self, workspace: Uuid, landing: Uuid, reason: &str) -> Result<Outcome, SessionError> {
        if reason.is_empty() { return Ok(Outcome::no("Say why it is over.", None)); }
        require(self.capabilities(), capability::LANDING_CLOSE, "landing.close")?;
        let bytes = |id: Uuid| bytes::Bytes::copy_from_slice(id.as_bytes());
        let payload = request::Payload::LandingClose(farcooler_protocol::v1::LandingClose {
            workspace_id: bytes(workspace), landing_id: bytes(landing), reason: reason.into(), actor: "user".into() });
        match self.value("landing.close", None, Some(payload)).await {
            Ok(result::Value::Landing(_)) => Ok(Outcome::done("The landing was closed.")),
            Ok(other) => Err(wrong("landing", &other)),
            Err(SessionError::Refused { what, .. }) if what == "landing_not_stuck" => Ok(Outcome::no(page::CHANGED, None)),
            Err(SessionError::Refused { what, .. }) if what == "reason" => Ok(Outcome::no("That reason is too long.", None)),
            Err(error) => Err(error),
        }
    }

    /// Run the landing's failed tickets again, one command each: every one moves the board's revision, so the state is
    /// read before each. A busy board moves between a read and its write, so a stale answer is read and sent again.
    async fn landing_retry(&self, workspace: Uuid, landing: Uuid) -> Result<Outcome, SessionError> {
        let mut done: Vec<String> = Vec::new();
        let mut tries = 0;
        loop {
            let Some(raw) = self.engine_state_for(workspace, tries).await? else {
                return Ok(repairs::retried(&done, Some(Outcome::no(crate::plan_json::STILL_READING, None))));
            };
            let (ticket, command) = match repairs::retry(workspace, &raw, landing, &done)? {
                Retry::Send(commands) => match commands.into_iter().next() { Some(first) => first, None => return Ok(repairs::retried(&done, None)) },
                Retry::Nothing(why) if done.is_empty() => return Ok(Outcome::no(why, None)),
                Retry::Nothing(_) => return Ok(repairs::retried(&done, None)),
            };
            let reply = self.engine_command(workspace, &command).await?;
            tries += 1;
            if tries < 3 && stale(&reply) { continue; }
            let outcome = page::receipt_outcome(page::Kind::Resolve, &reply);
            if !outcome.ok { return Ok(repairs::retried(&done, Some(outcome))); }
            done.push(ticket);
            tries = 0;
        }
    }

    /// The `landing.*` routes of [`Session::workflow_call`].
    pub(super) async fn landing_call(&self, method: &str, args: serde_json::Value) -> Result<serde_json::Value, SessionError> {
        #[derive(serde::Deserialize)] #[serde(deny_unknown_fields)]
        struct List { workspace: Uuid, #[serde(default)] before: Option<String>, #[serde(default)] limit: u32 }
        #[derive(serde::Deserialize)] #[serde(deny_unknown_fields)] struct Menu { workspace: Uuid, landing: Uuid, failed: bool }
        #[derive(serde::Deserialize)] #[serde(deny_unknown_fields)] struct Act { workspace: Uuid, landing: Uuid, press: Press }
        #[derive(serde::Deserialize)] #[serde(deny_unknown_fields)] struct One { workspace: Uuid, landing: Uuid }
        let bad = |e: serde_json::Error| protocol(&e.to_string());
        match method {
            "landing.list" => { let a: List = serde_json::from_value(args).map_err(bad)?;
                return self.landing_page(a.workspace, a.before, a.limit).await; }
            "landing.repairs" => { let a: Menu = serde_json::from_value(args).map_err(bad)?;
                serde_json::to_value(self.landing_repairs(a.workspace, a.landing, a.failed).await?) }
            "landing.repair" => { let a: Act = serde_json::from_value(args).map_err(bad)?;
                serde_json::to_value(self.landing_repair(a.workspace, a.landing, a.press).await?) }
            "landing.retry" => { let a: One = serde_json::from_value(args).map_err(bad)?;
                serde_json::to_value(self.landing_retry(a.workspace, a.landing).await?) }
            _ => return Err(protocol("unknown workflow Session method")),
        }.map_err(bad)
    }
}
