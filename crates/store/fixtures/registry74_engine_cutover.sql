-- The engine's cutover objects as registry 74 left them on a released runner (ov-2027), schema only,
-- for the test that migration 75 takes such a file to the schema a new install has.
CREATE TABLE engine_cutover_authority(singleton INTEGER PRIMARY KEY CHECK(singleton=1),phase TEXT NOT NULL CHECK(phase IN ('legacy','quiesced','committed','released')),incarnation INTEGER NOT NULL,manifest TEXT);
CREATE TABLE engine_cutover_workspaces(workspace BLOB PRIMARY KEY,incarnation INTEGER NOT NULL);
CREATE TABLE engine_cutover_items(task BLOB PRIMARY KEY,workspace TEXT NOT NULL,item TEXT NOT NULL,disposition TEXT NOT NULL,UNIQUE(workspace,item));
CREATE TABLE engine_cutover_ledger(source_pin TEXT NOT NULL,table_name TEXT NOT NULL,row_key TEXT NOT NULL,field TEXT NOT NULL,value_hash TEXT NOT NULL,destination TEXT NOT NULL,disposition TEXT NOT NULL,PRIMARY KEY(table_name,row_key,field));
CREATE TABLE engine_cutover_quarantine(resource TEXT PRIMARY KEY,reason TEXT NOT NULL);
CREATE TABLE engine_cutover_external(operation TEXT NOT NULL,resource TEXT NOT NULL,request_hash TEXT NOT NULL,fact TEXT NOT NULL,outcome TEXT NOT NULL,PRIMARY KEY(operation,resource));
CREATE TABLE engine_cutover_attempts(id TEXT PRIMARY KEY,manifest TEXT NOT NULL,proof TEXT NOT NULL);
CREATE TRIGGER engine_external_no_update BEFORE UPDATE ON engine_cutover_external BEGIN SELECT RAISE(ABORT,'immutable external reconciliation'); END;
CREATE TRIGGER engine_external_no_delete BEFORE DELETE ON engine_cutover_external BEGIN SELECT RAISE(ABORT,'immutable external reconciliation'); END;
CREATE TRIGGER engine_ledger_no_update BEFORE UPDATE ON engine_cutover_ledger BEGIN SELECT RAISE(ABORT,'immutable conservation ledger'); END;
CREATE TRIGGER engine_ledger_no_delete BEFORE DELETE ON engine_cutover_ledger BEGIN SELECT RAISE(ABORT,'immutable conservation ledger'); END;
CREATE TRIGGER engine_attempt_no_update BEFORE UPDATE ON engine_cutover_attempts BEGIN SELECT RAISE(ABORT,'immutable cutover attempt'); END;
CREATE TRIGGER engine_attempt_no_delete BEFORE DELETE ON engine_cutover_attempts BEGIN SELECT RAISE(ABORT,'immutable cutover attempt'); END;
CREATE TRIGGER engine_fence_landings_i BEFORE INSERT ON landings
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
                BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_landings_u BEFORE UPDATE ON landings
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
                BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_landings_d BEFORE DELETE ON landings
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
                BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_landing_tickets_i BEFORE INSERT ON landing_tickets
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
                BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_landing_tickets_u BEFORE UPDATE ON landing_tickets
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
                BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_landing_tickets_d BEFORE DELETE ON landing_tickets
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
                BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_answer_wakes_d BEFORE DELETE ON answer_wakes
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
                BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_hold_wakes_d BEFORE DELETE ON hold_wakes
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
                BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_message_wakes_d BEFORE DELETE ON message_wakes
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
                BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_task_delete_fence BEFORE DELETE ON tasks
        WHEN EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=OLD.id) AND (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
        BEGIN SELECT RAISE(ABORT,'retain migrated task identity'); END;
CREATE TRIGGER engine_freeze_workflow_states_i BEFORE INSERT ON workflow_states
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_states_u BEFORE UPDATE ON workflow_states
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_states_d BEFORE DELETE ON workflow_states
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_events_i BEFORE INSERT ON workflow_events
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_events_u BEFORE UPDATE ON workflow_events
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_events_d BEFORE DELETE ON workflow_events
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_receipts_i BEFORE INSERT ON workflow_receipts
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_receipts_u BEFORE UPDATE ON workflow_receipts
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_receipts_d BEFORE DELETE ON workflow_receipts
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_outbox_i BEFORE INSERT ON workflow_outbox
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_outbox_u BEFORE UPDATE ON workflow_outbox
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_outbox_d BEFORE DELETE ON workflow_outbox
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_wire_receipts_i BEFORE INSERT ON workflow_wire_receipts
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_wire_receipts_u BEFORE UPDATE ON workflow_wire_receipts
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_wire_receipts_d BEFORE DELETE ON workflow_wire_receipts
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_definitions_i BEFORE INSERT ON workflow_definitions
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_definitions_u BEFORE UPDATE ON workflow_definitions
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_definitions_d BEFORE DELETE ON workflow_definitions
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_configurations_i BEFORE INSERT ON workflow_configurations
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_configurations_u BEFORE UPDATE ON workflow_configurations
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_configurations_d BEFORE DELETE ON workflow_configurations
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_bundles_i BEFORE INSERT ON workflow_bundles
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_bundles_u BEFORE UPDATE ON workflow_bundles
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_bundles_d BEFORE DELETE ON workflow_bundles
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_bundle_selections_i BEFORE INSERT ON workflow_bundle_selections
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_bundle_selections_u BEFORE UPDATE ON workflow_bundle_selections
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_freeze_workflow_bundle_selections_d BEFORE DELETE ON workflow_bundle_selections
                WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1) IN ('quiesced','committed')
                BEGIN SELECT RAISE(ABORT,'engine dispatch frozen for cutover'); END;
CREATE TRIGGER engine_terminal_task_insert_fence BEFORE INSERT ON terminals
        WHEN EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=NEW.task_id) AND (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
        BEGIN SELECT RAISE(ABORT,'legacy task-bound terminal admission retired'); END;
CREATE TRIGGER engine_terminal_task_delete_fence BEFORE DELETE ON terminals
        WHEN EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=OLD.task_id) AND (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
        BEGIN SELECT RAISE(ABORT,'retain migrated terminal evidence'); END;
CREATE TRIGGER engine_terminal_task_update_fence BEFORE UPDATE OF task_id,worktree_id,workspace_id,command_preset,intent,runtime_confirmed,lease_generation,epoch,agent_session_id,role,pane_mode ON terminals
        WHEN (EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=OLD.task_id) OR EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=NEW.task_id)) AND (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
        AND NOT(OLD.task_id IS NEW.task_id AND OLD.worktree_id IS NEW.worktree_id AND OLD.workspace_id IS NEW.workspace_id AND OLD.command_preset IS NEW.command_preset AND OLD.intent IS NEW.intent AND OLD.runtime_confirmed IS NEW.runtime_confirmed AND OLD.lease_generation IS NEW.lease_generation AND OLD.epoch IS NEW.epoch AND OLD.agent_session_id IS NEW.agent_session_id AND OLD.role IS NEW.role AND OLD.pane_mode IS NEW.pane_mode)
        BEGIN SELECT RAISE(ABORT,'legacy task-bound terminal restart retired'); END;
CREATE TRIGGER engine_manual_insert BEFORE INSERT ON engine_manual_delivery
            WHEN NOT EXISTS(SELECT 1 FROM engine_cutover_authority WHERE singleton=1 AND phase='released' AND incarnation=NEW.incarnation)
            BEGIN SELECT RAISE(ABORT,'manual delivery needs the released engine incarnation'); END;
CREATE TRIGGER engine_fence_message_wakes_i BEFORE INSERT ON message_wakes
            WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy' AND NOT EXISTS(SELECT 1 FROM engine_manual_delivery d JOIN engine_cutover_authority a
        ON a.singleton=1 AND a.phase='released' AND a.incarnation=d.incarnation WHERE d.note_id=NEW.note_id)
            BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_message_wakes_u BEFORE UPDATE ON message_wakes
            WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy' AND NOT EXISTS(SELECT 1 FROM engine_manual_delivery d JOIN engine_cutover_authority a
        ON a.singleton=1 AND a.phase='released' AND a.incarnation=d.incarnation WHERE d.note_id=OLD.note_id)
            BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_answer_wakes_i BEFORE INSERT ON answer_wakes
            WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy' AND NOT EXISTS(SELECT 1 FROM engine_manual_delivery d JOIN engine_cutover_authority a
        ON a.singleton=1 AND a.phase='released' AND a.incarnation=d.incarnation WHERE d.note_id=NEW.note_id)
            BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_answer_wakes_u BEFORE UPDATE ON answer_wakes
            WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy' AND NOT EXISTS(SELECT 1 FROM engine_manual_delivery d JOIN engine_cutover_authority a
        ON a.singleton=1 AND a.phase='released' AND a.incarnation=d.incarnation WHERE d.note_id=OLD.note_id)
            BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_hold_wakes_i BEFORE INSERT ON hold_wakes
            WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy' AND NOT EXISTS(SELECT 1 FROM engine_manual_delivery d JOIN engine_cutover_authority a
        ON a.singleton=1 AND a.phase='released' AND a.incarnation=d.incarnation WHERE d.note_id=NEW.note_id)
            BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_hold_wakes_u BEFORE UPDATE ON hold_wakes
            WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy' AND NOT EXISTS(SELECT 1 FROM engine_manual_delivery d JOIN engine_cutover_authority a
        ON a.singleton=1 AND a.phase='released' AND a.incarnation=d.incarnation WHERE d.note_id=OLD.note_id)
            BEGIN SELECT RAISE(ABORT,'legacy execution authority retired'); END;
CREATE TRIGGER engine_fence_ticket_lines_d BEFORE DELETE ON ticket_lines
            WHEN (EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=OLD.task_id)
        AND NOT EXISTS(SELECT 1 FROM engine_stage_tickets WHERE task_id=OLD.task_id)) AND (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
            BEGIN SELECT RAISE(ABORT,'task owned by workflow engine'); END;
CREATE TRIGGER engine_fence_ticket_work_d BEFORE DELETE ON ticket_work
            WHEN (EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=OLD.task_id)
        AND NOT EXISTS(SELECT 1 FROM engine_stage_tickets WHERE task_id=OLD.task_id)) AND (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
            BEGIN SELECT RAISE(ABORT,'task owned by workflow engine'); END;
CREATE TRIGGER engine_fence_task_blocks_d BEFORE DELETE ON task_blocks
            WHEN (EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=OLD.task_id)
        AND NOT EXISTS(SELECT 1 FROM engine_stage_tickets WHERE task_id=OLD.task_id)) AND (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
            BEGIN SELECT RAISE(ABORT,'task owned by workflow engine'); END;
CREATE TRIGGER engine_fence_task_blocks_i BEFORE INSERT ON task_blocks
        WHEN (EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=NEW.task_id)
        AND NOT EXISTS(SELECT 1 FROM engine_stage_tickets WHERE task_id=NEW.task_id)) AND (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
        BEGIN SELECT RAISE(ABORT,'task owned by workflow engine'); END;
CREATE TRIGGER engine_fence_task_blocks_u BEFORE UPDATE ON task_blocks
        WHEN ((EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=OLD.task_id)
        AND NOT EXISTS(SELECT 1 FROM engine_stage_tickets WHERE task_id=OLD.task_id)) OR (EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=NEW.task_id)
        AND NOT EXISTS(SELECT 1 FROM engine_stage_tickets WHERE task_id=NEW.task_id))) AND (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
        BEGIN SELECT RAISE(ABORT,'task owned by workflow engine'); END;
CREATE TRIGGER engine_task_identity_fence BEFORE UPDATE OF id,workspace_id,repository_id,key,former_key,worktree_id ON tasks
        WHEN (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy' AND EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=OLD.id)
        AND NOT(OLD.id IS NEW.id AND OLD.workspace_id IS NEW.workspace_id AND OLD.repository_id IS NEW.repository_id AND OLD.key IS NEW.key AND OLD.former_key IS NEW.former_key AND OLD.worktree_id IS NEW.worktree_id)
        BEGIN SELECT RAISE(ABORT,'migrated task identity is fenced'); END;
CREATE TRIGGER engine_task_execution_fence BEFORE UPDATE OF status,status_since ON tasks
        WHEN EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=OLD.id) AND (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
        BEGIN SELECT RAISE(ABORT,'legacy task execution authority retired'); END;
CREATE TRIGGER engine_task_wait_fence BEFORE UPDATE OF wait_kind,wait_line,wait_rank,wait_until,wait_event,wait_since ON tasks
        WHEN (EXISTS(SELECT 1 FROM workflow_owned_items WHERE task_id=OLD.id)
        AND NOT EXISTS(SELECT 1 FROM engine_stage_tickets WHERE task_id=OLD.id)) AND (SELECT phase FROM engine_cutover_authority WHERE singleton=1)!='legacy'
        BEGIN SELECT RAISE(ABORT,'legacy task execution authority retired'); END;
