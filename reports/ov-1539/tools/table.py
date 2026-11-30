import json,os,collections,sys
S=os.environ['FARCOOLER_SCRATCH']
rows=json.load(open(f'{S}/rows.json'))
macjobs=json.load(open(f'{S}/macjobs.json'))
G={
 'A':['workflow_held_queue_orchestrator_proof_changes_refuse_without_writes','one_stray_idle_frame_mid_turn_gets_no_enter','a_draft_or_a_dialog_is_refused_untyped','a_draft_drawn_just_before_a_sends_first_paste_refuses_it_untyped','the_screen_is_read_after_the_rollout_check','a_claude_beside_background_shells_takes_a_message_as_its_next_turn','a_turn_begun_beside_background_shells_takes_the_message_under_the_fence','a_runner_notice_left_by_a_long_turn_is_sent_when_it_ends','the_kernel_knows_this_process_and_when_it_started'],
 'B':['a_reviewer_keeps_running_after_its_queued_pause_times_out'],
 'C':['a_native_pause_freezes_processes_and_the_steps_deadline_then_resumes_the_same_pane','a_killed_hold_refuses_settlement_while_a_detached_command_writes'],
 'D':['workflow_a_provision_starts_while_four_builds_hold_every_agent_place','workflow_execution_phases_follow_claims_and_slots'],
 'E':['ov1427_restart_reaps_a_native_owner_that_survived_the_runner'],
 'F':['build_cleanup_cancelled_releases_gradle_reports_and_target','build_cleanup_group_inherits_published_folder_list'],
 'G':['a_stray_whose_parent_exited_first_is_still_accounted_for','a_process_that_left_the_group_keeps_end_from_succeeding'],
 'H':['waiting_adopted_worktree_checks_source_readers_and_external_processes','waiting_adopted_worktree_releases_build_output_and_reclaims_older_output_on_startup','startup_reclaims_unrecorded_private_output_and_keeps_live_group_output'],
 'J':['a_command_is_held_through_a_registry_being_written','an_answer_is_told_exactly_once_across_a_restart','a_shell_in_the_pane_is_claude_gone','an_earlier_or_another_prompt_is_not_it','a_persons_message_to_a_busy_codex_goes_by_the_queue'],
 'K':['ov1425_restarts_reviewed_tickets_in_place_with_one_notice','published_policy_is_pumped_without_start_commands_and_can_pause_and_resume','workflow_native_builds_overlap_each_on_its_own_hook_socket','workflow_work_enqueued_during_a_sweep_starts_without_waiting'],
}
grp={t:g for g,ts in G.items() for t in ts}
jobs=collections.defaultdict(dict)
for r in macjobs:
    if r['job'].startswith('Rust native tests'): jobs[(r['run'],r['job'][-4:-1])][r['attempt']]=r
logs={r['jobid']: r for r in rows}
def fails(r,name): return (name=='.tmp' and bool(r['leak'])) or any(t['test']==name for t in r['tests'])
def other(run,shard,attempt,maxattempt,name):
    earlier, later, again = [], [], []
    for a in range(1,maxattempt+1):
        if a==attempt: continue
        job=jobs[(run,shard)].get(a)
        if not job or job['concl'] not in ('success', 'failure'): continue
        log=logs.get(job['jobid'])
        if log and fails(log,name):
            again.append(a)
        elif job['concl']=='success' or (log and log['summary']):
            (earlier if a < attempt else later).append(a)
    if later:
        return 'passed on rerun '+', '.join(map(str,later)), 'passed later'
    if earlier:
        return 'passed before failure on '+', '.join(map(str,earlier)), 'passed earlier only'
    if again:
        return 'failed on all observed attempts', 'repeated failure'
    return 'no other observed result', 'no other result'
out=[]
for r in rows:
    if not r['job'].startswith('Rust native tests') or r['concl']=='cancelled': continue
    shard=r['job'][-4:-1]
    items=[(t['test'].split('::')[-1], t['test'], t['loc'].replace('crates/daemon/src/','')) for t in r['tests']]
    if r['leak']: items.append(('leftover '+', '.join(r['leak']),'.tmp','leak check'))
    for short,full,loc in items:
        text,result=other(r['run'],shard,r['attempt'],r['maxattempt'],full)
        out.append(dict(run=r['run'],attempt=r['attempt'],max=r['maxattempt'],shard=shard,sha=r['sha'][:9],test=short,loc=loc,other=text,result=result,group='I' if full=='.tmp' else grp[short]))
json.dump(out,open(f'{S}/table.json','w'),indent=1)
print('| Run | Attempt | Shard | Commit | Test | Panic at | Same shard, other attempts | Group |')
print('| --- | --- | --- | --- | --- | --- | --- | --- |')
for o in out:
    print(f"| {o['run']} | {o['attempt']} of {o['max']} | {o['shard']} | {o['sha']} | `{o['test']}` | {o['loc']} | {o['other']} | {o['group']} |")
c=collections.Counter((o['group'],o['result']) for o in out); print(sorted(c.items()), len(out), file=sys.stderr)
