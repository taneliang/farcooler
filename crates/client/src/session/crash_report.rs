//! `crash.report` (ov-797): a phone sends one crash's signature to its
//! owner's runner. Since ov-2103 also a JavaScript error's, and a screen's
//! that failed to draw.
//!
//! The args are decoded with `deny_unknown_fields`, so a key beyond the
//! signature's (a message, a thread name, a call tree) is refused here,
//! before anything is sent, rather than dropped quietly: a phone that grew a
//! field it shouldn't send finds out in its own tests. A runner without the
//! `crash_reports` and `app_faults` capabilities is refused here too, and so is
//! one whose owner this device isn't: `member.list` is asked first, and the
//! report is sent only when it answers that the caller is the owner.

use farcooler_protocol::ErrorCode;
use farcooler_protocol::capability::{APP_FAULTS, CRASH_REPORTS};
use farcooler_protocol::v1::{self as pb, request, result};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::results::wrong;
use super::{Session, SessionError, require};

/// What a phone may send: the signature, and nothing else.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Args {
    kind: String,
    exception_type: Option<i32>,
    exception_code: Option<i64>,
    signal: Option<i32>,
    #[serde(default)]
    exception_name: String,
    frames: Vec<Frame>,
    #[serde(default)]
    app_version: String,
    #[serde(default)]
    app_build: String,
    #[serde(default)]
    os: String,
    #[serde(default)]
    screen: String,
    #[serde(default)]
    times: u32,
    send_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    binary: String,
    offset: u64,
    #[serde(default)]
    symbol: String,
    depth: u32,
    #[serde(default)]
    own: bool,
}

/// `args` as the wire's payload. Anything else is refused `invalid-argument`,
/// the runner's own code for a report it won't have: sent again, it would be
/// refused again. No other failure says that of a report.
pub(crate) fn payload_of(args: &Value) -> Result<pb::CrashReport, SessionError> {
    let a: Args = serde_json::from_value(args.clone()).map_err(|e| SessionError::Refused {
        code: ErrorCode::InvalidArgument as i32,
        retryable: false,
        message: format!("crash.report takes a signature only: {e}"),
        what: "report".into(),
    })?;
    Ok(pb::CrashReport {
        kind: a.kind,
        exception_type: a.exception_type,
        exception_code: a.exception_code,
        signal: a.signal,
        exception_name: a.exception_name,
        frames: a
            .frames
            .into_iter()
            .map(|f| pb::CrashFrame { binary: f.binary, offset: f.offset, symbol: f.symbol, depth: f.depth, own: f.own })
            .collect(),
        app_version: a.app_version,
        app_build: a.app_build,
        os: a.os,
        screen: a.screen,
        times: a.times,
        send_id: a.send_id.map(|id| id.as_bytes().to_vec().into()).unwrap_or_default(),
    })
}

impl Session {
    /// `crash.report`: answers `{count, task}`. Refused `not_yours`, with
    /// nothing of the report sent, by a runner whose owner this device isn't.
    pub async fn crash_report(&self, args: &Value) -> Result<Value, SessionError> {
        let required = [CRASH_REPORTS, APP_FAULTS];
        for capability in required {
            require(self.capabilities(), capability, "crash.report")?;
        }
        let payload = request::Payload::CrashReport(payload_of(args)?);
        if !self.members().await?.you.is_empty() {
            return Err(SessionError::Refused {
                code: ErrorCode::NotYours as i32,
                retryable: false,
                message: "only a runner's owner sends it a crash".into(),
                what: "not_yours".into(),
            });
        }
        let required = required.map(str::to_string).to_vec();
        match self.value_requiring("crash.report", None, Some(payload), required).await? {
            result::Value::CrashRecorded(r) => Ok(json!({ "count": r.count, "task": r.task_key })),
            other => Err(wrong("crash_recorded", &other)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signature() -> Value {
        json!({
            "kind": "crash", "exception_type": 1, "exception_code": 0, "signal": 11,
            "exception_name": "", "app_version": "1.4", "app_build": "1093", "os": "iPhone OS 26.1 (23B85)",
            "frames": [{ "binary": "FarCooler", "offset": 7982, "symbol": "", "depth": 0, "own": true }],
        })
    }

    /// The signature's fields reach the payload as they were given.
    #[test]
    fn a_signature_becomes_the_payload() {
        let p = payload_of(&signature()).unwrap();
        assert_eq!((p.kind.as_str(), p.exception_type, p.signal, p.app_build.as_str()), ("crash", Some(1), Some(11), "1093"));
        assert_eq!(p.frames, vec![pb::CrashFrame { binary: "FarCooler".into(), offset: 7982, symbol: String::new(), depth: 0, own: true }]);
    }

    /// A real crash's signature, as the deleted phone app read it out of
    /// MetricKit (`test/fixtures/crash-report/signature.json`), is one this
    /// end takes whole.
    #[test]
    fn the_phones_signature_is_taken() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../test/fixtures/crash-report/signature.json");
        let args: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let p = payload_of(&args).unwrap();
        assert_eq!((p.exception_name.as_str(), p.frames.len()), ("NSInvalidArgumentException", 11));
        assert_eq!(p.frames.iter().filter(|f| f.own).map(|f| f.depth).collect::<Vec<_>>(), [11]);
    }

    /// **Only the owner's own runner is sent one.** A runner that says this
    /// device is a member's, or was, hears no `crash.report` at all, and neither
    /// does one without the capabilities. The owner's gets it, with both named.
    #[tokio::test]
    async fn only_the_owners_runner_is_sent_a_report() {
        use crate::session::teammate::tests::{a_scripted_runner, every_capability, ok};
        let runner = |you: &'static str, capabilities: Vec<String>| {
            a_scripted_runner(
                pb::Scope::Control,
                capabilities,
                Box::new(move |r| match r.method.as_str() {
                    "member.list" => ok(result::Value::MemberList(pb::MemberList { you: you.into(), ..Default::default() })),
                    _ => ok(result::Value::CrashRecorded(pb::CrashRecorded { count: 2, task_key: "ov-9".into() })),
                }),
            )
        };
        let owners = runner("", every_capability()).await;
        assert_eq!(owners.session().await.crash_report(&signature()).await.unwrap(), json!({ "count": 2, "task": "ov-9" }));
        let sent = owners.requests().into_iter().find(|r| r.method == "crash.report").unwrap();
        assert_eq!(sent.required_capabilities, [CRASH_REPORTS, APP_FAULTS]);

        for you in ["bob", "(released)"] {
            let theirs = runner(you, every_capability()).await;
            let refused = theirs.session().await.crash_report(&signature()).await.unwrap_err();
            assert!(matches!(refused, SessionError::Refused { ref what, .. } if what == "not_yours"), "{refused:?}");
            assert!(!theirs.methods().contains(&"crash.report".to_string()), "{you}");
        }
        for without in [CRASH_REPORTS, APP_FAULTS] {
            let old = runner("", every_capability().into_iter().filter(|c| c != without).collect()).await;
            assert!(old.session().await.crash_report(&signature()).await.is_err());
            assert!(old.methods().is_empty(), "{without}: {:?}", old.methods());
        }
    }

    /// A failed screen's fields reach the payload too.
    #[test]
    fn a_failed_screen_becomes_the_payload() {
        let args = json!({
            "kind": "screen", "exception_name": "TypeError", "screen": "Board", "times": 3, "send_id": "0190b5c0-0000-4000-8000-000000000001", "app_version": "1.4", "app_build": "1093", "os": "iOS 26.1",
            "frames": [{ "binary": "main.jsbundle", "offset": 7982, "depth": 0, "own": true }],
        });
        let p = payload_of(&args).unwrap();
        assert_eq!((p.kind.as_str(), p.screen.as_str(), p.times, p.signal), ("screen", "Board", 3, None));
        assert_eq!(p.send_id[..], Uuid::parse_str("0190b5c0-0000-4000-8000-000000000001").unwrap().as_bytes()[..]);
    }

    /// A key beyond the signature's, at the top or in a frame, is refused
    /// before anything is sent, as the runner refuses what a report can't hold.
    #[test]
    fn anything_more_is_refused() {
        for (at, key) in [(None, "composedMessage"), (None, "callStackTree"), (Some(0), "threadName"), (Some(0), "subFrames")] {
            let mut args = signature();
            match at {
                None => args[key] = json!("x"),
                Some(i) => args["frames"][i][key] = json!("x"),
            }
            assert!(matches!(payload_of(&args), Err(SessionError::Refused { code, message, .. }) if code == ErrorCode::InvalidArgument as i32 && message.contains(key)), "{key} was let through");
        }
    }
}
