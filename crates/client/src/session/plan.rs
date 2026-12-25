//! The plan layer's two reads on a session (ov-274), and the news that a plan moved.

use super::*;

impl Session {
    /// One board's plan: its themes, lanes and the queued order (`plan.get`,
    /// ov-274). EXPERIMENTAL. Refused without a round trip on a runner that
    /// doesn't advertise `board_plan`, so a phone never waits on a runner that
    /// can't answer.
    pub async fn plan(&self, workspace: Uuid) -> Result<farcooler_protocol::v1::Plan, SessionError> {
        require(self.capabilities(), farcooler_protocol::capability::BOARD_PLAN, "plan.get")?;
        let mut pages = crate::plan_pages::PlanPages::overview(bytes::Bytes::copy_from_slice(workspace.as_bytes()));
        loop {
            let payload = request::Payload::PlanGet(pages.request());
            match self.value("plan.get", None, Some(payload)).await? {
                result::Value::Plan(page) => {
                    if let Some(plan) = pages.push(page)? {
                        return Ok(plan);
                    }
                }
                other => return Err(wrong("plan", &other)),
            }
        }
    }

    /// What changed on a board's plan after `held`, the revision a client
    /// holds (`plan.get since_revision`, ov-1764): the parts that moved with
    /// `since` naming them, nothing when none did (about 20 bytes), or
    /// `since.reread` when the client must read the whole plan again. One
    /// round trip, never paged.
    pub async fn plan_since(&self, workspace: Uuid, held: u64) -> Result<farcooler_protocol::v1::Plan, SessionError> {
        require(self.capabilities(), farcooler_protocol::capability::BOARD_PLAN, "plan.get")?;
        let payload = request::Payload::PlanGet(farcooler_protocol::v1::PlanGetRequest {
            workspace_id: bytes::Bytes::copy_from_slice(workspace.as_bytes()),
            since_revision: Some(held),
            ..Default::default()
        });
        match self.value("plan.get", None, Some(payload)).await? {
            result::Value::Plan(plan) => Ok(plan),
            other => Err(wrong("plan", &other)),
        }
    }

    /// `plan_since` in the apps' shape (`plan_json`, with `revision` and
    /// `since`). A runner that doesn't know `since_revision` answers the whole
    /// plan, which has no `since`: the caller takes it as one. The workflow
    /// state is read again when the answer is a whole plan or says the engine
    /// moved (`since.workflow`); otherwise the caller keeps what it holds.
    pub async fn plan_with_workflow_since(&self, workspace: Uuid, held: u64) -> Result<serde_json::Value, SessionError> {
        let plan = self.plan_since(workspace, held).await?;
        let reread = plan.since.as_ref().is_some_and(|s| s.reread);
        let moved = plan.since.as_ref().is_none_or(|s| s.workflow);
        if reread || !moved || !self.can(farcooler_protocol::capability::WORKFLOW_COMMANDS) {
            return Ok(crate::plan_json::plan_json(&plan));
        }
        let read = async {
            let mut pages = crate::plan_json::WorkflowPlanPages::new(workspace);
            loop {
                let reply = self.start_request(pages.request())?.value().await?;
                if let Some(state) = pages.push(reply)? {
                    break Ok(state);
                }
            }
        };
        crate::plan_json::with_workflow_state(&plan, workspace, Some(read)).await
    }

    /// The apps' Plan read delegates enrichment to the same shared reader the CLI uses,
    /// so Mac, phone and wasm receive the authenticated engine presentation.
    pub async fn plan_with_workflow(&self, workspace: Uuid) -> Result<serde_json::Value, SessionError> {
        let plan = self.plan(workspace).await?;
        let read = self.can(farcooler_protocol::capability::WORKFLOW_COMMANDS).then_some(async {
            let mut pages = crate::plan_json::WorkflowPlanPages::new(workspace);
            loop {
                let reply = self.start_request(pages.request())?.value().await?;
                if let Some(state) = pages.push(reply)? {
                    break Ok(state);
                }
            }
        });
        crate::plan_json::with_workflow_state(&plan, workspace, read).await
    }

    /// The owner keeps one ruling (`ruling.set` to confirmed, as `user`,
    /// ov-333). Refused without a round trip on a runner without
    /// `board_ruling_actions`. A phone offers no other move: reversing is a
    /// request to the orchestrator.
    pub async fn keep_ruling(&self, ruling: Uuid) -> Result<(), SessionError> {
        use farcooler_protocol::v1::{BoardRulingState, RulingSet};
        require(self.capabilities(), farcooler_protocol::capability::BOARD_RULING_ACTIONS, "ruling.set")?;
        let payload = request::Payload::RulingSet(RulingSet {
            ruling_id: bytes::Bytes::copy_from_slice(ruling.as_bytes()),
            state: BoardRulingState::Confirmed as i32,
            note: None,
            actor: "user".into(),
            sha: None,
        });
        match self.value("ruling.set", None, Some(payload)).await? {
            result::Value::BoardRuling(_) => Ok(()),
            other => Err(wrong("board_ruling", &other)),
        }
    }

    /// Write a theme's Next line (`board_theme.update`, ov-775), as the person
    /// at this device. An empty line clears it. Refused without a round trip on
    /// a runner without `board_plan`; the runner's own gate decides whose edit
    /// it is, and a refusal comes back as `Refused`.
    pub async fn set_theme_next(&self, theme: Uuid, next: &str) -> Result<(), SessionError> {
        require(self.capabilities(), farcooler_protocol::capability::BOARD_PLAN, "board_theme.update")?;
        let payload = request::Payload::BoardThemeUpdate(farcooler_protocol::v1::BoardThemeUpdate {
            theme_id: bytes::Bytes::copy_from_slice(theme.as_bytes()),
            next: Some(next.to_string()),
            actor: "user".into(),
            ..Default::default()
        });
        match self.value("board_theme.update", None, Some(payload)).await? {
            result::Value::BoardThemeView(_) => Ok(()),
            other => Err(wrong("board_theme_view", &other)),
        }
    }

    /// The owner puts an initiative at place `to` of the board's ranking
    /// (`board_theme.move`, ov-2074).
    pub async fn move_theme(&self, theme: Uuid, to: u32) -> Result<(), SessionError> {
        require(self.capabilities(), farcooler_protocol::capability::BOARD_THEME_MOVE, "board_theme.move")?;
        let payload = request::Payload::BoardThemeMove(farcooler_protocol::v1::BoardThemeMove {
            theme_id: bytes::Bytes::copy_from_slice(theme.as_bytes()),
            to,
            actor: "user".into(),
        });
        match self.value("board_theme.move", None, Some(payload)).await? {
            result::Value::BoardThemeView(_) => Ok(()),
            other => Err(wrong("board_theme_view", &other)),
        }
    }

    /// The owner keeps every open ruling on a board (`ruling.keep_all`,
    /// ov-333). Answers how many it kept.
    pub async fn keep_all_rulings(&self, workspace: Uuid) -> Result<usize, SessionError> {
        require(self.capabilities(), farcooler_protocol::capability::BOARD_RULING_ACTIONS, "ruling.keep_all")?;
        let payload = request::Payload::RulingKeepAll(farcooler_protocol::v1::RulingKeepAll {
            workspace_id: bytes::Bytes::copy_from_slice(workspace.as_bytes()),
            actor: "user".into(),
        });
        match self.value("ruling.keep_all", None, Some(payload)).await? {
            result::Value::RulingsKept(k) => Ok(k.rulings.len()),
            other => Err(wrong("rulings_kept", &other)),
        }
    }

    /// A page of the board's landings, newest first (`landing.list`, ov-1765): up to `limit`
    /// (0 for the runner's choice) older than `before`, the `next_before` of the page before.
    pub async fn landing_list(
        &self,
        workspace: uuid::Uuid,
        before: Option<String>,
        limit: u32,
    ) -> Result<farcooler_protocol::v1::LandingList, SessionError> {
        require(self.capabilities(), farcooler_protocol::capability::LANDING_LIST, "landing.list")?;
        let payload = request::Payload::LandingList(farcooler_protocol::v1::LandingListRequest {
            workspace_id: bytes::Bytes::copy_from_slice(workspace.as_bytes()),
            limit,
            before,
        });
        match self.value("landing.list", None, Some(payload)).await? {
            result::Value::LandingList(list) => Ok(list),
            other => Err(wrong("landing_list", &other)),
        }
    }

    /// One theme's or lane's record, oldest first (`plan.events`, ov-274).
    pub async fn plan_events(
        &self,
        subject: farcooler_protocol::v1::plan_events_request::Subject,
    ) -> Result<farcooler_protocol::v1::PlanEventList, SessionError> {
        require(self.capabilities(), farcooler_protocol::capability::BOARD_PLAN, "plan.events")?;
        let payload = request::Payload::PlanEvents(farcooler_protocol::v1::PlanEventsRequest {
            subject: Some(subject),
            since_ms: 0,
        });
        match self.value("plan.events", None, Some(payload)).await? {
            result::Value::PlanEventList(list) => Ok(list),
            other => Err(wrong("plan_event_list", &other)),
        }
    }
}

#[cfg(test)]
mod tests {
    /// A plan written on a board is news of that board (ov-274): not nothing,
    /// which is what it was while no phone read the plan, and not `Fleet`.
    #[test]
    fn a_plan_event_is_news_of_its_board() {
        use farcooler_protocol::v1::event::Payload;
        let board = uuid::Uuid::from_u128(9);
        let news = super::FleetEvent::of(Payload::PlanChanged(farcooler_protocol::v1::PlanChanged {
            workspace_id: bytes::Bytes::copy_from_slice(board.as_bytes()),
            actor: "manager".into(),
            ..Default::default()
        }));
        assert_eq!(news, Some(super::FleetEvent::Plan { workspace: board }));
    }
}
