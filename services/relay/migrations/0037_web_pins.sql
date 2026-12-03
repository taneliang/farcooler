-- The passkey's signed statements of each runner's host key (ov-1597), so a
-- browser holding the same synced passkey, without PRF, gets the runners and
-- their pins back without trusting this relay for them.
--
-- `statement` is the exact JSON text the passkey signed (its SHA-256 is the
-- WebAuthn challenge), in the clear: runner ids, labels, login users and
-- host-key fingerprints, which need integrity, not secrecy. The page checks
-- every statement against the passkey's own key before using a pin; this
-- relay can withhold one but not forge it. `authenticator_data`,
-- `client_data` and `signature` are the passkey's assertion, base64url. `id`
-- is the base64url SHA-256 of `statement`. `src/web-pins.ts` reads and writes
-- it; only `account_id` itself ever does.
--
-- Additive only: a new table the previous worker never reads. ON DELETE
-- CASCADE, so removing an account still goes through on the old worker.
CREATE TABLE web_pins (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  credential TEXT NOT NULL,
  statement TEXT NOT NULL,
  authenticator_data TEXT NOT NULL,
  client_data TEXT NOT NULL,
  signature TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, id)
);
