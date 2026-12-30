//! The web Plan's read over one session (ov-1758): `plan.sections`, as `glacier_plan` words it.
use farcooler_protocol::capability;
use farcooler_protocol::v1 as pb;
use uuid::Uuid;

use super::*;

/// What the caller holds, by section: each digest as the last read said it.
#[derive(Default, serde::Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Held { running: Option<String>, next: Option<String>, initiatives: Option<String>, rulings: Option<String> }

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Sections { workspace: Uuid, #[serde(default)] held: Held, #[serde(default)] limit: u32 }

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Agents { workspace: Uuid, #[serde(default)] held: Option<String> }

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ThemeMove { theme: Uuid, to: u32 }

/// A digest as text: a JS number would round it.
fn digest(text: Option<&str>) -> u64 { text.and_then(|t| t.parse().ok()).unwrap_or(0) }

fn id(bytes: &bytes::Bytes) -> String { Uuid::from_slice(bytes).map(|id| id.to_string()).unwrap_or_default() }

fn ticket_json(t: &pb::PlanTicket) -> serde_json::Value {
    let status = t.status();
    json!({
        "task": id(&t.task_id), "key": t.key, "title": t.title, "since": t.status_since,
        "status": status.as_str_name().trim_start_matches("TASK_STATUS_").to_ascii_lowercase(),
        "run": t.run.as_ref().map(|r| json!({ "phase": r.phase, "stage": r.stage_kind, "gate": r.gate, "principal": r.gate_principal, "reason": r.reason })),
        "step": t.step, "steps": t.steps, "stepId": t.step_id, "landing": t.landing, "checking": t.checking, "stepSince": t.step_since,
        "role": t.agent_role().as_str_name().trim_start_matches("AGENT_ROLE_").to_ascii_lowercase(), "doing": t.doing,
        "after": t.after, "asks": t.asks, "question": t.question, "forSlot": t.for_slot,
    })
}

/// The sections the runner sent, each with its digest; one it left out is null and still stands.
pub(crate) fn sections_json(s: &pb::PlanSections) -> serde_json::Value {
    let tickets = |all: &[pb::PlanTicket]| all.iter().map(ticket_json).collect::<Vec<_>>();
    json!({
        "running": s.running.as_ref().map(|r| json!({ "digest": r.digest.to_string(), "used": r.slots_used, "slots": r.slots, "tickets": tickets(&r.tickets) })),
        "next": s.next.as_ref().map(|n| json!({ "digest": n.digest.to_string(), "total": n.total, "tickets": tickets(&n.tickets) })),
        "initiatives": s.initiatives.as_ref().map(|i| json!({ "digest": i.digest.to_string(), "initiatives": i.initiatives.iter().map(|i| {
            let c = i.counts.unwrap_or_default();
            json!({ "id": id(&i.theme_id), "name": i.name, "outcome": i.outcome, "next": i.next, "ask": i.owner_ask, "paused": i.paused, "place": i.place, "closedNext": i.closed_next, "closedStory": i.closed_story,
                "done": c.done, "total": c.backlog + c.todo + c.needs_decision + c.in_progress + c.in_review + c.done + c.cancelled })
        }).collect::<Vec<_>>() })),
        "rulings": s.rulings.as_ref().map(|r| json!({ "digest": r.digest.to_string(), "total": r.total, "rulings": r.rulings.iter().map(|r| json!({
            "id": id(&r.id), "number": r.number, "decision": r.decision, "why": r.why, "reversal": r.reversal, "at": r.created_at, "keys": r.task_keys,
        })).collect::<Vec<_>>() })),
    })
}

impl Session {
    /// The sections that differ from what the caller holds, with what this browser may do to them. `old` from a runner
    /// without `plan.sections`.
    async fn plan_sections(&self, a: Sections) -> Result<serde_json::Value, SessionError> {
        if !self.can(capability::PLAN_SECTIONS) { return Ok(json!({ "old": true })); }
        let control = self.granted_scope() != "read";
        let payload = request::Payload::PlanSections(pb::PlanSectionsRequest {
            workspace_id: bytes::Bytes::copy_from_slice(a.workspace.as_bytes()),
            running: digest(a.held.running.as_deref()),
            next: digest(a.held.next.as_deref()),
            initiatives: digest(a.held.initiatives.as_deref()),
            rulings: digest(a.held.rulings.as_deref()),
            next_limit: a.limit,
        });
        let sections = match self.value("plan.sections", None, Some(payload)).await? {
            result::Value::PlanSections(sections) => sections,
            other => return Err(wrong("plan_sections", &other)),
        };
        let mut said = sections_json(&sections);
        said["edit"] = json!(control);
        said["keep"] = json!(control && self.can(capability::BOARD_RULING_ACTIONS));
        said["reorder"] = json!(control && self.board_order_label().is_some());
        said["themes"] = json!(control && self.can(capability::BOARD_THEME_MOVE));
        Ok(said)
    }

    async fn plan_agents(&self, a: Agents) -> Result<serde_json::Value, SessionError> {
        if !self.can(capability::PLAN_AGENTS) {
            // Said once: a list that already has it hasn't moved.
            return Ok(if a.held.as_deref() == Some("0") { json!({ "digest": "0" }) } else { json!({ "digest": "0", "agents": [] }) });
        }
        let held = digest(a.held.as_deref());
        let payload = request::Payload::PlanAgents(pb::PlanAgentsRequest {
            workspace_id: bytes::Bytes::copy_from_slice(a.workspace.as_bytes()), digest: held,
        });
        let read = match self.value("plan.agents", None, Some(payload)).await? {
            result::Value::PlanAgents(read) => read,
            other => return Err(wrong("plan_agents", &other)),
        };
        if read.digest == held { return Ok(json!({ "digest": read.digest.to_string() })); }
        let mut plan = crate::plan_json::plan_json(&pb::Plan { agents: read.agents, cards: read.cards, ..Default::default() });
        Ok(json!({ "digest": read.digest.to_string(), "agents": plan["agents"].take() }))
    }

    /// The `plan.*` routes of [`Session::workflow_call`].
    pub(super) async fn plan_call(&self, method: &str, args: serde_json::Value) -> Result<serde_json::Value, SessionError> {
        match method {
            // The engine's steps at work, for the app's list of who is (ov-2237): each is in no list of terminals.
            // None from a runner that can't say them alone. No `agents` when they are the ones `held` digests.
            "plan.agents" => {
                self.plan_agents(serde_json::from_value(args).map_err(|e| SessionError::Protocol(e.to_string()))?).await
            }
            "plan.sections" => {
                self.plan_sections(serde_json::from_value(args).map_err(|e| SessionError::Protocol(e.to_string()))?).await
            }
            "plan.theme_move" => {
                let a: ThemeMove = serde_json::from_value(args).map_err(|e| SessionError::Protocol(e.to_string()))?;
                self.move_theme(a.theme, a.to).await?;
                Ok(serde_json::Value::Null)
            }
            _ => Err(SessionError::Protocol("unknown workflow Session method".into())),
        }
    }
}
