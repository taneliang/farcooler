-- The touch at They Match also signs a request for the browser's session key
-- (ov-2036, `src/join.ts`).
--
-- `session` is what `join/approve` was sent: a JSON object of the request, the
-- passkey's pin statement and its assertion. The relay hands it to the runner
-- with `register`'s answer and then clears it. It can't make one up: the runner
-- checks the passkey's signature.
--
-- `registered_at` marks a claim spent, where the row used to be deleted, so the
-- waiting page can hear what became of it. `let_in_at` is when the runner said
-- the browser's keys are written, and `session_expires_at` when its session key
-- ends, NULL for none. Rows still go when they expire.
--
-- Additive only: four nullable columns the previous worker never names.
ALTER TABLE join_tickets ADD COLUMN session TEXT;
ALTER TABLE join_tickets ADD COLUMN registered_at INTEGER;
ALTER TABLE join_tickets ADD COLUMN let_in_at INTEGER;
ALTER TABLE join_tickets ADD COLUMN session_expires_at INTEGER;
