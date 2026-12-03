-- The relay's own notices to an account (ov-1612 review): what a browser's
-- service worker shows when a Web Push wakes it. A Web Push carries nothing
-- (web-push.ts), so the worker asks `/v1/account/notices` for these and shows
-- the relay's words, never the Needs You line. The first is a runner connected
-- by `farcooler runner connect`: its name and place as the relay recorded them
-- at start.
--
-- A row is kept a day, the time a push service holds a wake-up for a browser
-- it can't reach, and cleared by a later notice once it is older.
--
-- Additive only: a new table the previous worker never reads, whose one
-- foreign key into an older table is ON DELETE CASCADE, so removing an account
-- still goes through on the old worker.
CREATE TABLE account_notices (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX account_notices_by_account ON account_notices (account_id, created_at);
CREATE INDEX account_notices_by_age ON account_notices (created_at);
