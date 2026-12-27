-- The hash of the install's own secret (ov-2150). A push token isn't proof of
-- whose a phone is, so a row moves to another account, or is deleted with no
-- session, only for the install that shows this (`src/app-push.ts`,
-- `src/directory/notices.ts`). NULL on a row an older app made: no other
-- account can take it.
--
-- Additive only: the previous worker never names the column.
ALTER TABLE app_push ADD COLUMN secret_hash TEXT;
