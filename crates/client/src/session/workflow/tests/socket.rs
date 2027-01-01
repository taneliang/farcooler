//! Actual isolated socket -> Session -> shared guard -> durable daemon receipt trace.
use super::*;
use std::sync::{Arc, atomic::{AtomicI32, Ordering}};
use farcooler_daemon::{rpc::RpcFactory, service::Service, watch::Watcher,
    workflow_runtime::{Runtime, coding_definition}};
use farcooler_protocol::v1::Scope;
use farcooler_transport::{Peer, HandshakeConfig, UnixListenerServer};
/// One daemon with an engine at a time in this process, as on a runner. What an engine has to say is told to every
/// watcher in the process, on the engine's own runtime: another harness's engine would start a read of this one's
/// store there, and dropping this one's runtime would not wait for it (ov-2334). So a test holds one harness at a
/// time. nextest gives each test a process of its own, where this never waits.
static ONE_DAEMON: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
struct Harness {
    socket: std::path::PathBuf, workspace: Uuid, scope: Arc<AtomicI32>, worker: tokio::task::JoinHandle<()>,
    stop: tokio::sync::watch::Sender<bool>,
    /// Everything on the daemon's side runs on this: the server, its connections and their reads, and the engine.
    daemon: Option<tokio::runtime::Runtime>,
    service: Arc<Service>,
    /// After everything that could write in it, so it is removed when all of that has gone.
    _dir: farcooler_core::scratch::Scratch,
    /// Last: the next harness starts once this folder is gone.
    _alone: tokio::sync::MutexGuard<'static, ()>,
}
impl Harness {
    /// Stops the engine and waits for the effects it has running, then ends the rest (`Drop`), which removes the
    /// folder. Every test that starts a harness ends with this: dropping the daemon's runtime alone would cut the
    /// engine's git off while it ran, and that writes on after the folder is removed (ov-1831).
    async fn shutdown(mut self) {
        let _ = self.stop.send(true);
        // The runtime returns once the effects it has running have ended.
        (&mut self.worker).await.expect("the workflow runtime ends cleanly");
        let store = Arc::downgrade(&self.service.store);
        drop(self);
        assert!(store.upgrade().is_none(), "something still held the service's store open as its folder was removed");
    }
}
impl Drop for Harness {
    /// Ending the server's accept loop leaves each connection running, and a read it started on a blocking thread
    /// runs whether or not anybody waits. A read of the store can open its log again, in a folder being removed
    /// (ov-2334). Dropping the daemon's runtime drops every task on it and waits for every blocking one.
    fn drop(&mut self) {
        let finished = self.worker.is_finished();
        let _ = self.stop.send(true);
        // On a thread of its own: a runtime can't be dropped from inside another, which the test's body is.
        let daemon = self.daemon.take();
        let ended = std::thread::spawn(move || drop(daemon)).join();
        // A test that already failed keeps its own message.
        assert!((finished && ended.is_ok()) || std::thread::panicking(), "end the test with Harness::shutdown");
    }
}
async fn start() -> Harness { start_seeded(|_, _| {}).await }
async fn start_seeded(seed: impl FnOnce(&std::path::Path, Uuid)) -> Harness {
    start_with_service(|path, workspace, _| seed(path, workspace)).await
}

async fn start_with_service(seed: impl FnOnce(&std::path::Path, Uuid, &Service)) -> Harness {
    start_with_engine(false, seed).await
}
/// `own`: the service runs its own engine over its own store, tracking the board's open cards, as the daemon does
/// at start. Otherwise the engine is a fixture beside it. End an `own` test with `stop_workflows`, then `shutdown`.
async fn start_with_engine(own: bool, seed: impl FnOnce(&std::path::Path, Uuid, &Service)) -> Harness {
    let alone=ONE_DAEMON.lock().await;
    let dir=farcooler_core::scratch::short("wf927");
    let mut runtime=Runtime::create(&dir.path().join("runtime")).await.unwrap();
    let handle=runtime.command_handle(&runtime.controller()).unwrap();
    let (stop,rx)=tokio::sync::watch::channel(false);
    // Threads of its own, because nothing drives it but them: the test's runtime runs the clients.
    let daemon=tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
    let service=Arc::new(daemon.spawn(Service::open_in(dir.path().join("home"))).await.unwrap().unwrap());
    let root=service.store.create_repository_root(service.host_id,"/fixture",0).unwrap();
    let repo=service.store.create_repository(service.host_id,root.id,"fixture","/fixture/.git","").unwrap();
    let workspace=service.store.ensure_main_workspace(repo.id).unwrap().id;
    seed(&dir.path().join("runtime/workflow.sqlite"), workspace, &service);
    let worker=daemon.spawn(async move {runtime.run(rx).await.unwrap()});
    if own { { let _on=daemon.enter(); service.start_workflows().unwrap(); } service.track_tickets(None).await; }
    service.store.bind_owner_device("phone",None).unwrap();
    let socket=dir.path().join("d.sock"); let listener={ let _on=daemon.enter(); UnixListenerServer::bind(&socket).unwrap() };
    let svc=service.clone(); let scope=Arc::new(AtomicI32::new(Scope::Control as i32)); let scope2=scope.clone();
    daemon.spawn(async move {listener.serve(move |_| {
        let rpc=RpcFactory::new(svc.clone(),Watcher::new(svc.clone()),
            Arc::new(tokio::sync::Notify::new()),Peer {client_id:Some("phone".into()),scope:Scope::try_from(scope2.load(Ordering::SeqCst)).unwrap()});
        Some((HandshakeConfig {daemon_version:"fixture".into()},if own {rpc} else {rpc.with_workflow_fixture(handle.clone())}))
    }).await.unwrap()});
    Harness {socket,workspace,scope,worker,stop,daemon:Some(daemon),service,_dir:dir,_alone:alone}
}
async fn seed(session: &Session, h: &Harness, item: &str, revision: u64, sequence: u64) {
    if sequence == 1 {
        let mut definition=coding_definition(false);
        definition.stages[0].progression=Progression::AwaitApproval {principal:"owner".into()};
        let a=wire::Action::Publish { reason:None, notifications:None,adapter:None,mutation:Mutation {id:"publish".into(),sequence:1,revision:0,epoch:1},expected_pin:None,definition};
        let receipt=session.workflow_wire(h.workspace,serde_json::to_string(&a).unwrap()).await.unwrap();
    assert!(receipt.pointer("/receipt/result/Ok").is_some(),"seed {item} revision={revision} sequence={sequence}: {receipt}");
    }
    let raw=read_now(session,h.workspace).await;
    let pin=raw.configuration["pin"].as_str().unwrap().to_string();
    let a=wire::Action::Enqueue {mutation:Mutation {id:format!("enqueue-{item}"),sequence,revision,epoch:1},item:item.into(),pin};
    let receipt=session.workflow_wire(h.workspace,serde_json::to_string(&a).unwrap()).await.unwrap();
    assert!(receipt.pointer("/receipt/result/Ok").is_some(),"seed {item} revision={revision} sequence={sequence}: {receipt}");
}
async fn call(session: &Session, method: &str, args: serde_json::Value) -> serde_json::Value {
    if let Some(workspace)=args["workspace"].as_str() { settle(session,workspace.parse().unwrap()).await; }
    session.workflow_call(method,args).await.unwrap()
}
/// Asks until a read of the board is a new one. A `workflow.get` over half a second is answered with the last, which
/// says its `age_ms` (ov-2162), so on a slow machine a test that just wrote would see the board from before (ov-2215).
async fn settle(session: &Session, workspace: Uuid) {
    tokio::time::timeout(std::time::Duration::from_secs(60), async {
        while session.read_workflow(workspace).await.unwrap().get("age_ms").is_some() {}
    }).await.expect("a new read of the workflow");
}
/// `session`'s snapshot of the board as it now is.
async fn read_now(session: &Session, workspace: Uuid) -> WorkflowSnapshot {
    settle(session,workspace).await;
    session.workflow_snapshot(workspace,Style::Apple).await.unwrap()
}

/// A real queued group's group-only verbs must survive the authenticated Plan read,
/// not just a hand-built presentation passed straight to the layout golden.
#[tokio::test]
async fn landing_group_reaches_the_plan_over_the_socket() {
    use farcooler_workflow::{GroupDef, StageKind};
    let mut definition = coding_definition(false);
    definition.schema = 2;
    definition.max_reworks = 0;
    definition.rework_target = None;
    let template = definition.stages[0].clone();
    let mut join = template.clone();
    join.id = "join".into();
    join.kind = StageKind::Join { group: "landing".into(), adopt: true };
    let mut build = template.clone();
    build.kind = StageKind::Build;
    definition.stages = vec![build, join];
    let steps = [StageKind::AwaitBase, StageKind::Fold, StageKind::Run, StageKind::Push, StageKind::AwaitCi]
        .into_iter().enumerate().map(|(index, kind)| {
            let mut stage = template.clone();
            stage.id = format!("landing-{index}");
            stage.kind = kind;
            // Hold the group before any fixture effect runs so every read sees it open.
            if index == 0 { stage.progression = Progression::AwaitApproval { principal: "owner".into() }; }
            stage
        }).collect();
    definition.groups.insert("landing".into(), GroupDef { limit: Some(8), exclusive: "landing-main".into(), steps });
    definition.validate().unwrap();
    let group_definition = definition.group_definition("landing").unwrap();
    group_definition.validate_group().unwrap();
    assert!(group_definition.validate().is_err(), "the regression needs group-only validation");
    // Seed before the fixture executor starts: production landing adapters are
    // outside its allowlist, but the durable reducer and authenticated read are real.
    let h = start_seeded(|path, workspace| {
        let store = farcooler_store::Store::open(path).unwrap();
        for index in 0..3 {
            let state = store.workflow_state(&workspace.to_string()).unwrap()
                .unwrap_or_else(|| State::empty(workspace.to_string(), 1));
            let (command, grant) = match index {
                0 => (Command::Enqueue { item: "ov-1105".into(), definition: definition.clone(), policy_pin: "policy".into(),
                    resource: "landing-resource".into(), dependencies: Default::default(), initial_candidate: None }, Grant::Controller),
                1 => {
                    let item = &state.items["ov-1105"];
                    let effect = item.pending.clone().unwrap();
                    let claim = store.workflow_claim_effect(&workspace.to_string(), &effect, "fixture",
                        state.revision, state.epoch, 1000, 2000).unwrap().unwrap();
                    assert!(store.workflow_admit_effect(&claim, 1000).unwrap());
                    (Command::Observe { item: "ov-1105".into(), effect: effect.clone(), run: item.run.clone(), fence: item.fence,
                        outcome: farcooler_workflow::Outcome::Passed(farcooler_workflow::Evidence {
                            candidate: "candidate".into(), manifest: "manifest".into(), receipt: "receipt".into(), policy_pin: "policy".into() }) },
                        Grant::Operation { effect, run: item.run.clone(), fence: item.fence })
                },
                _ => (Command::Queue { item: "ov-1105".into() }, Grant::Controller),
            };
            let receipt = store.workflow_apply(&Input { schema: 1, id: format!("seed-group-{index}"),
                workspace: workspace.to_string(), expected_revision: state.revision, epoch: 1,
                source: "fixture".into(), source_sequence: index + 1, now_ms: 1000,
                grant, command, landing_holds: Default::default(), busy_resources: Default::default() }).unwrap();
            assert!(receipt.result.is_ok(), "{receipt:?}");
        }
    }).await;
    let session = Session::connect_local(&h.socket).await.unwrap();
    let plan = session.plan_with_workflow(h.workspace).await.unwrap();
    assert_eq!(plan["workflow"]["landingGroups"][0]["members"], json!(["ov-1105"]));
    h.shutdown().await;
}

#[tokio::test]
async fn workflow_session_socket_lost_reply_reconnect_stale_and_auth_change() {
    let h=start().await; let session=Session::connect_local(&h.socket).await.unwrap();
    seed(&session,&h,"a",0,1).await;
    let raw=call(&session,"workflow.snapshot",json!({"workspace":h.workspace,"style":"apple"})).await;
    let snapshot:WorkflowSnapshot=serde_json::from_value(raw.clone()).unwrap();
    assert_eq!(snapshot.presentation.schema,2);
    assert_eq!(snapshot.context.capabilities.decision_principal.as_deref(),Some("owner"));
    let action=snapshot.presentation.runs[0].actions.iter().find(|a|a.kind==cards::ActionKind::Cancel).unwrap();
    let args=json!({"workspace":h.workspace,"style":"apple","item":"a","action":action,"identity":{
        "id":"cancel-a","sequence":2,"revision":snapshot.state.revision,"epoch":snapshot.state.epoch}});
    let result=call(&session,"workflow.prepare_action",args.clone()).await;
    let prepared:PreparedWorkflowAction=serde_json::from_value(result["prepared"].clone()).unwrap();
    let bytes=prepared.json.clone();
    let parsed=wire::parse(&bytes).unwrap();
    let pending=session.start(parsed.method(),Some(h.workspace),Some(request::Payload::WorkflowCommand(
        WorkflowCommand {schema:1,json:bytes.clone()})),vec![capability::WORKFLOW_COMMANDS.into()]).unwrap();
    let observer=Session::connect_local(&h.socket).await.unwrap();
    let accepted=tokio::time::timeout(std::time::Duration::from_secs(10),async {
        loop { let s=read_now(&observer,h.workspace).await;
            if s.state.items["a"].phase==farcooler_workflow::Phase::Cancelled {break s;}
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    drop(pending);drop(session);
    let restored:PreparedWorkflowAction=serde_json::from_str(&serde_json::to_string(&prepared).unwrap()).unwrap();
    assert_eq!(restored.json,bytes);
    let replacement=Session::connect_local(&h.socket).await.unwrap();
    let receipt=call(&replacement,"workflow.submit_action",json!({"prepared":restored})).await;
    assert!(receipt.pointer("/receipt/result/Ok").is_some());
    assert_eq!(call(&replacement,"workflow.submit_action",json!({"prepared":prepared})).await,receipt);
    assert_eq!(read_now(&replacement,h.workspace).await.state,accepted.state);
    assert!(replacement.workflow_call("workflow.prepare_action",args).await.is_err());
    let mut conflict=prepared.clone();
    let mut tampered:serde_json::Value=serde_json::from_str(&conflict.json).unwrap();
    tampered["mutation"]["revision"]=json!(accepted.state.revision);
    conflict.json=tampered.to_string();
    assert!(replacement.workflow_submit_action(&conflict).await.is_err(),"identity reuse with changed bytes must conflict");
    // A new observation with identical state but a different authenticated scope
    // must not validate a descriptor from the previous caller context.
    seed(&replacement,&h,"b",accepted.state.revision,3).await;
    let old=read_now(&replacement,h.workspace).await;
    h.scope.store(Scope::HostAdmin as i32,Ordering::SeqCst);
    let changed=Session::connect_local(&h.socket).await.unwrap();
    let new=read_now(&changed,h.workspace).await;
    assert_eq!(old.state,new.state);assert_ne!(old.context.binding,new.context.binding);
    let a=old.presentation.runs.iter().find(|r|r.item=="b").unwrap().actions.iter().find(|a|a.kind==cards::ActionKind::Approve).unwrap();
    assert!(changed.workflow_prepare_action(h.workspace,Style::Apple,"b",a.clone(),WorkflowCommandIdentity {
        id:"approve-b".into(),sequence:4,revision:old.state.revision,epoch:old.state.epoch }).await.is_err());
    let fresh=new.presentation.runs.iter().find(|r|r.item=="b").unwrap().actions.iter().find(|a|a.kind==cards::ActionKind::Cancel).unwrap();
    let PreparedWorkflowResult::Mutation {prepared:stale_pending}=changed.workflow_prepare_action(h.workspace,Style::Apple,"b",fresh.clone(),
        WorkflowCommandIdentity {id:"cancel-b".into(),sequence:4,revision:new.state.revision,epoch:new.state.epoch}).await.unwrap() else {panic!()};
    let PreparedWorkflowResult::Mutation {prepared:concurrent}=changed.workflow_prepare_action(h.workspace,Style::Apple,"b",fresh.clone(),
        WorkflowCommandIdentity {id:"concurrent-cancel-b".into(),sequence:4,revision:new.state.revision,epoch:new.state.epoch}).await.unwrap() else {panic!()};
    assert!(changed.workflow_submit_action(&concurrent).await.unwrap().pointer("/receipt/result/Ok").is_some());
    let refused=changed.workflow_submit_action(&stale_pending).await.unwrap();
    assert!(refused.pointer("/receipt/result/Err/Stale").is_some() || refused["receipt"]["result"]["Err"]=="Stale", "{refused}");
    assert_eq!(changed.workflow_submit_action(&stale_pending).await.unwrap(),refused);
    // A revoke/readmit cycle changes authenticated context even after replacement.
    let before=read_now(&changed,h.workspace).await;
    h.service.sessions().mark_revoked("phone");
    h.service.sessions().readmit("phone").unwrap();
    let readmitted=Session::connect_local(&h.socket).await.unwrap();
    let after=read_now(&readmitted,h.workspace).await;
    assert_eq!(before.state,after.state);assert_ne!(before.context.binding,after.context.binding);
    // Authority withdrawal also refuses already prepared receipt retries.
    h.service.store.set_device_cap("phone",Some(farcooler_store::access::Cap::Viewer)).unwrap();
    assert!(readmitted.workflow_submit_action(&prepared).await.is_err());
    for extra in ["capabilities","principal","grant","snapshot"] {
        let mut args=json!({"workspace":h.workspace,"style":"apple"});args[extra]=json!("forged");
        assert!(replacement.workflow_call("workflow.snapshot",args).await.is_err());
        // The case is the caller's to name: a call that leaves it out is refused, not shown in another platform's.
        assert!(replacement.workflow_call("workflow.snapshot",json!({"workspace":h.workspace})).await.is_err());
    }
    eprintln!("trace=Session/C-JNI-dispatch -> authenticated getter -> schema2 -> opaque Cancel -> prepared bytes -> dropped answer -> reconnect durable receipt; stale/auth-context/withdrawal refused; prepared={bytes}; receipt={receipt}");
    h.shutdown().await;
}

#[tokio::test]
async fn workflow_session_socket_effectful_approval_retry_does_not_reexecute() {
    let h=start().await;let session=Session::connect_local(&h.socket).await.unwrap();
    seed(&session,&h,"a",0,1).await;
    let snapshot=read_now(&session,h.workspace).await;
    let action=snapshot.presentation.runs[0].actions.iter().find(|a|a.kind==cards::ActionKind::Approve).unwrap();
    let PreparedWorkflowResult::Mutation {prepared}=session.workflow_prepare_action(h.workspace,Style::Apple,"a",action.clone(),
        WorkflowCommandIdentity {id:"approve-effectful".into(),sequence:2,revision:snapshot.state.revision,epoch:snapshot.state.epoch}).await.unwrap() else {panic!()};
    let bytes=prepared.json.clone();let wire=wire::parse(&bytes).unwrap();
    let lost=session.start(wire.method(),Some(h.workspace),Some(request::Payload::WorkflowCommand(
        WorkflowCommand {schema:1,json:bytes.clone()})),vec![capability::WORKFLOW_COMMANDS.into()]).unwrap();
    let observer=Session::connect_local(&h.socket).await.unwrap();
    let done=tokio::time::timeout(std::time::Duration::from_secs(10),async {
        loop {let s=read_now(&observer,h.workspace).await;
            if s.state.items["a"].phase==farcooler_workflow::Phase::Done {break s;}
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    drop(lost);drop(session);
    let replacement=Session::connect_local(&h.socket).await.unwrap();
    let restored:PreparedWorkflowAction=serde_json::from_str(&serde_json::to_string(&prepared).unwrap()).unwrap();
    assert_eq!(restored.json,bytes);
    let receipt=replacement.workflow_submit_action(&restored).await.unwrap();
    assert!(receipt.pointer("/receipt/result/Ok").is_some());
    assert_eq!(replacement.workflow_submit_action(&restored).await.unwrap(),receipt);
    assert_eq!(read_now(&replacement,h.workspace).await.state,done.state);
    assert!(done.state.revision>receipt["receipt"]["result"]["Ok"].as_u64().unwrap());
    eprintln!("effectful trace=opaque Approve -> pending exact bytes -> automatic fixture stages Done -> discard reply -> reconnect same receipt twice; unchanged final state revision={}; request={bytes}; receipt={receipt}",done.state.revision);
    h.shutdown().await;
}

#[tokio::test]
async fn workflow_session_selection_route_stale_auth_and_retry() {
    let h=start().await; let session=Session::connect_local(&h.socket).await.unwrap();
    seed(&session,&h,"FeatureA",0,1).await;
    let snapshot=read_now(&session,h.workspace).await;
    assert_eq!(snapshot.host,h.service.host_id.to_string());
    let action=snapshot.presentation.runs[0].actions.iter().find(|a|a.kind==cards::ActionKind::Approve).unwrap();
    let args=json!({"workspace":h.workspace,"style":"apple","item":"FeatureA","action":action,
        "revision":snapshot.presentation.revision.to_string(),"epoch":snapshot.presentation.epoch.to_string()});
    let result=call(&session,"workflow.prepare_selection",args.clone()).await;
    let prepared:PreparedWorkflowAction=serde_json::from_value(result["prepared"].clone()).unwrap();
    let before=prepared.json.clone();
    let wire: serde_json::Value=serde_json::from_str(&before).unwrap();
    let sequence=wire["mutation"]["sequence"].as_u64().unwrap();
    assert_eq!(sequence,snapshot.state.source_sequences.get("wire:owner").copied().unwrap_or(0)+1);
    let accepted=call(&session,"workflow.submit_action",json!({"prepared":prepared})).await;
    assert!(accepted.pointer("/receipt/result/Ok").is_some());
    assert_eq!(read_now(&session,h.workspace).await.state.source_sequences.get("wire:owner"),Some(&sequence));
    drop(session);
    let replacement=Session::connect_local(&h.socket).await.unwrap();
    assert_eq!(call(&replacement,"workflow.submit_action",json!({"prepared":prepared})).await,accepted);
    assert_eq!(before,prepared.json);
    assert!(replacement.workflow_call("workflow.prepare_selection",args.clone()).await.is_err());
    let mut forged=args.clone();forged["capabilities"]=json!({"controller":true});
    assert!(replacement.workflow_call("workflow.prepare_selection",forged).await.is_err());
    let mut rounded=args.clone();rounded["revision"]=json!(snapshot.presentation.revision);
    assert!(replacement.workflow_call("workflow.prepare_selection",rounded).await.is_err());
    h.service.sessions().mark_revoked("phone");
    assert!(replacement.workflow_call("workflow.submit_action",json!({"prepared":prepared})).await.is_err());
    eprintln!("FeatureA actual socket/shared selection -> persisted envelope -> submit -> replacement Session same receipt -> stale selection and revoked retry refused; bytes={before}; receipt={accepted}");
    h.shutdown().await;
}

/// Private browser evidence bridge. Explicit trusted fixture admission, never
/// a production listener or a claim about an enrolled owner's credentials.
#[tokio::test]
#[ignore = "owned browser harness only"]
async fn workflow_host_browser_bridge() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let output=std::path::PathBuf::from(std::env::var("OV930_BROWSER_BRIDGE").expect("private output directory"));
    let h=start().await;
    let session=Session::connect_local(&h.socket).await.unwrap();
    seed(&session,&h,"FeatureA",0,1).await; drop(session);
    let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    std::fs::write(output.join("ready.json"),json!({"port":listener.local_addr().unwrap().port(),"workspace":h.workspace}).to_string()).unwrap();
    let mut submitted=Vec::new(); let mut receipts=Vec::new(); let mut preparations=0; let mut lossless=Vec::new();
    loop {
        let (mut stream,_)=tokio::time::timeout(std::time::Duration::from_secs(120),listener.accept()).await.unwrap().unwrap();
        let mut bytes=Vec::new(); let (header_end,length)=loop {
            let mut buf=[0u8;4096];let n=stream.read(&mut buf).await.unwrap();assert!(n>0);bytes.extend_from_slice(&buf[..n]);
            if let Some(end)=bytes.windows(4).position(|v|v==b"\r\n\r\n") {
                let headers=String::from_utf8_lossy(&bytes[..end]);
                let length=headers.lines().find_map(|s|s.to_ascii_lowercase().strip_prefix("content-length:")
                    .map(|n|n.trim().parse::<usize>().unwrap())).unwrap_or(0);
                break (end+4,length)
            }
            assert!(bytes.len()<16*1024);
        };
        assert!(length<1024*1024);
        while bytes.len()<header_end+length {let mut buf=[0u8;4096];let n=stream.read(&mut buf).await.unwrap();assert!(n>0);bytes.extend_from_slice(&buf[..n]);}
        let body:serde_json::Value=serde_json::from_slice(&bytes[header_end..header_end+length]).unwrap();
        let method=body["method"].as_str().unwrap();
        let result=if method=="stop" {json!({"stopped":true})} else {
            // Fresh actual Session for each call, equivalent fixture admission.
            // The browser adapter still controls prepare, persistence and retry.
            let current=Session::connect_local(&h.socket).await.unwrap();
            let maximum=method=="workflow.prepare_selection" && body["args"]["revision"]=="18446744073709551614";
            if method=="workflow.prepare_selection" && !maximum {preparations+=1;}
            if method=="workflow.submit_action" {submitted.push(body["args"]["prepared"].clone());}
            let result=if maximum {
                assert_eq!(body["args"]["epoch"],"18446744073709551615");
                let error=current.workflow_call(method,body["args"].clone()).await.unwrap_err();
                assert!(matches!(error,SessionError::Refused { ref what,.. } if what=="workflow_stale"));
                lossless.push(body["args"].clone());
                json!({"error":"workflow_stale"})
            } else {call(&current,method,body["args"].clone()).await};
            if method=="workflow.submit_action" {receipts.push(result.clone());}
            result
        };
        let raw=result.to_string();
        let response=format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",raw.len(),raw);
        stream.write_all(response.as_bytes()).await.unwrap();stream.shutdown().await.unwrap();
        if method=="stop" {break;}
    }
    assert_eq!(preparations,1);assert_eq!(submitted.len(),2);assert_eq!(submitted[0],submitted[1]);assert_eq!(receipts[0],receipts[1]);
    let current=Session::connect_local(&h.socket).await.unwrap();let final_state=read_now(&current,h.workspace).await;
    assert_eq!(final_state.state.items["FeatureA"].phase,farcooler_workflow::Phase::Done);
    std::fs::write(output.join("result.json"),json!({"preparations":preparations,"submitted":submitted,"receipts":receipts,
        "lossless_stale_observations":lossless,"final_revision":final_state.state.revision,"phase":final_state.state.items["FeatureA"].phase}).to_string()).unwrap();
    eprintln!("actual browser -> host adapter -> shared Session/C-JNI dispatch -> Unix socket -> Runtime FeatureA Done; same prepared bytes/receipt after discarded answer, preparations={preparations}");
    h.shutdown().await;
}

#[tokio::test]
async fn workflow_reasoned_socket_selection_loss_and_reconnect() {
    let h=start().await;let session=Session::connect_local(&h.socket).await.unwrap();
    let mut definition=coding_definition(true);
    definition.stages.iter_mut().find(|s|matches!(s.kind,farcooler_workflow::StageKind::Review(_))).unwrap().kind=
        farcooler_workflow::StageKind::Review(farcooler_workflow::Reviewer::Person("owner".into()));
    let pin=definition.pin();
    let mutation=|id:&str|Mutation{id:id.into(),revision:0,epoch:1,sequence:1};
    session.workflow_wire(h.workspace,serde_json::to_string(&wire::Action::Publish{ reason:None,notifications:None,adapter:None,mutation:mutation("b-publish"),expected_pin:None,definition}).unwrap()).await.unwrap();
    session.workflow_wire(h.workspace,serde_json::to_string(&wire::Action::Enqueue{mutation:mutation("b-enqueue"),item:"B".into(),pin}).unwrap()).await.unwrap();
    let snapshot=tokio::time::timeout(std::time::Duration::from_secs(10),async {
        loop {let s=read_now(&session,h.workspace).await;
            if s.state.items["B"].phase==farcooler_workflow::Phase::WaitingReview{break s;}
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;}
    }).await.unwrap();
    let card=&snapshot.presentation.runs[0];let action=card.actions.iter().find(|a|a.kind==cards::ActionKind::RequestRework).unwrap();
    let fixture:serde_json::Value=serde_json::from_str(include_str!("../../../testdata/workflow-rework.json")).unwrap();
    let reason=fixture["reason"].as_str().unwrap();
    let mut args=json!({"workspace":h.workspace,"style":"apple","item":"B","action":action,"revision":snapshot.state.revision.to_string(),"epoch":snapshot.state.epoch.to_string(),"reason":""});
    let invalid=call(&session,"workflow.prepare_selection",args.clone()).await;
    assert_eq!(invalid["kind"],"Validation");assert!(invalid.get("prepared").is_none());
    args["reason"]=json!(reason);
    let prepared_reply=call(&session,"workflow.prepare_selection",args.clone()).await;
    let prepared:PreparedWorkflowAction=serde_json::from_value(prepared_reply["prepared"].clone()).unwrap();
    let bytes=prepared.json.clone();let parsed=wire::parse(&bytes).unwrap();
    let lost=session.start(parsed.method(),Some(h.workspace),Some(request::Payload::WorkflowCommand(WorkflowCommand{schema:1,json:bytes.clone()})),vec![capability::WORKFLOW_COMMANDS.into()]).unwrap();
    let observer=Session::connect_local(&h.socket).await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(10),async {
        loop {let s=read_now(&observer,h.workspace).await;
            if !s.state.items["B"].rework_history.is_empty(){assert_eq!(s.state.items["B"].rework_history[0].reason,reason);break;}
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;}
    }).await.unwrap();
    drop(lost);drop(session);
    let replacement=Session::connect_local(&h.socket).await.unwrap();
    let restored:PreparedWorkflowAction=serde_json::from_str(&serde_json::to_string(&prepared).unwrap()).unwrap();
    assert_eq!(restored.json,bytes);
    let receipt=replacement.workflow_submit_action(&restored).await.unwrap();
    assert!(receipt.pointer("/receipt/result/Ok").is_some(),"{receipt}");
    assert_eq!(replacement.workflow_submit_action(&restored).await.unwrap(),receipt);
    assert!(replacement.workflow_call("workflow.prepare_selection",args).await.is_err());
    let mut changed=restored.clone();let mut payload:serde_json::Value=serde_json::from_str(&changed.json).unwrap();
    payload["reason"]=json!("edited after acceptance");changed.json=payload.to_string();
    assert!(replacement.workflow_submit_action(&changed).await.is_err());
    let mut unsupported=restored;unsupported.schema=99;
    assert!(replacement.workflow_submit_action(&unsupported).await.is_err());
    eprintln!("B authenticated Session validation -> exact prepared reason -> accepted-before-answer-loss -> replacement Session identical receipt; request={bytes}; receipt={receipt}");
    h.shutdown().await;
}

/// A ticket filed as the orchestrator files one: the web board makes none.
fn file_ticket(h: &Harness, title: &str, intent: &str) -> Uuid {
    h.service.store.create_task_complete(
        h.workspace,
        &farcooler_store::TaskUpdate {
            title: title.into(), intent: intent.into(), acceptance: vec![], constraints: vec![],
            labels: vec![], worktree_id: None,
        },
        farcooler_store::Actor::User,
    ).unwrap().id
}

#[tokio::test]
async fn web_board_ticket_marks_read_over_the_socket() {
    use crate::web_board::Intent;

    let h = start().await;
    let a = Session::connect_local(&h.socket).await.unwrap();
    let repo = h.service.store.get_workspace(h.workspace).unwrap().repository_id;
    let task = file_ticket(&h, "Original title", "Verify the web board.");

    let ticket = a.web_ticket(h.workspace, task).await.unwrap();
    assert_eq!(ticket["task"]["title"], "Original title");
    let through = ticket["mark"].as_i64().unwrap();
    a.web_board_intent(h.workspace, Intent::Mark { task: Some(task), through }).await.unwrap();
    let b = Session::connect_local(&h.socket).await.unwrap();
    assert_eq!(b.web_board(h.workspace, repo).await.unwrap()["unread"], "0 unread");

    h.scope.store(Scope::Read as i32, Ordering::SeqCst);
    let reader = Session::connect_local(&h.socket).await.unwrap();
    assert!(reader.web_ticket(h.workspace, task).await.unwrap()["mark"].is_null());
    assert!(matches!(reader.web_board_intent(h.workspace, Intent::Mark { task: Some(task), through }).await,
        Err(SessionError::Refused { code, .. }) if code == farcooler_protocol::v1::ErrorCode::ScopeDenied as i32));
    h.shutdown().await;
}

#[tokio::test]
async fn web_board_collects_a_workspace_bigger_than_a_control_response() {
    let h = start().await;
    let session = Session::connect_local(&h.socket).await.unwrap();
    let repo = h.service.store.get_workspace(h.workspace).unwrap().repository_id;
    let intent = "Long acceptance context and release evidence for an older ticket. ".repeat(950);
    let count = 22;
    assert!(intent.len() * count > farcooler_protocol::MAX_CONTROL_ENVELOPE_BYTES);
    for i in 0..count {
        file_ticket(&h, &format!("Ticket {i}"), &intent);
    }
    let board = session.web_board(h.workspace, repo).await.unwrap();
    let backlog = board["columns"].as_array().unwrap().iter()
        .find(|column| column["title"] == "Backlog").unwrap();
    let rows = backlog["rows"].as_array().unwrap();
    assert_eq!(rows.len(), count);
    assert_eq!(rows[0]["title"], "Ticket 0");
    assert_eq!(rows[count - 1]["title"], format!("Ticket {}", count - 1));
    h.shutdown().await;
}

mod web_review;
