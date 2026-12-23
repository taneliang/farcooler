-- Where Apple reaches the iPhone app (ov-2075): one row per install, as
-- `web_push` is one per browser.
--
-- Apart from `devices`, on purpose. That table is the retired apps', and what
-- goes to it carries a runner's own words. What goes here is the relay's fixed
-- words and ciphertext (`src/app-push.ts`).
--
-- `environment` is which of Apple's two services made the token. `keys` is a
-- JSON list of the fingerprints of the phone's session keys, one per runner,
-- which say whose ciphertext is this phone's; the relay already sees each
-- beside its ciphertext (`account_notices.sealed`).
--
-- Additive only: a new table the previous worker never names.
CREATE TABLE app_push (
  token TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  keys TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX app_push_account ON app_push(account_id);
