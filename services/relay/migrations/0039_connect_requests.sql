-- `farcooler runner connect` (ov-1612, design reports/ov-1587.md): a runner
-- asks to be put in an account, and a signed-in person types its code.
--
-- `connect_requests` is one waiting runner. Its secret (which only the runner
-- holds, to poll and finish) and its code (which the person types at
-- /connect) are kept as hashes only. The runner's key is the one its finish
-- must be signed by. `place` is where the request came from, as Cloudflare
-- reported it, for the confirm page and the relay's notice. A row is gone
-- when the runner finishes, and cleared by a later start once it expires.
--
-- `connect_misses` counts wrong codes typed at /connect, by account and by
-- address, per window (`connect.ts` names the windows), so guessing a code is
-- held to the design's limits. Rows from past windows are cleared by a later
-- start.
--
-- `runners.connected_from` is where a connected runner's request came from, so
-- a runner's page can say so beside its Remove (nullable, so the previous
-- worker's INSERT never names it).
--
-- Additive only: two new tables the previous worker never reads, a nullable
-- column on an old one, and the one foreign key into an older table is ON
-- DELETE CASCADE, so removing an account still goes through on the old worker.
CREATE TABLE connect_requests (
  secret_hash TEXT PRIMARY KEY NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  install_key TEXT NOT NULL,
  name TEXT NOT NULL,
  runner_key_fingerprint TEXT NOT NULL,
  place TEXT,
  country TEXT,
  address_key TEXT NOT NULL,
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  confirmed_at INTEGER,
  polled_at INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX connect_requests_by_expiry ON connect_requests (expires_at);
CREATE INDEX connect_requests_by_address ON connect_requests (address_key);

CREATE TABLE connect_misses (
  key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  misses INTEGER NOT NULL,
  PRIMARY KEY (key, window_start)
);
CREATE INDEX connect_misses_by_window ON connect_misses (window_start);

ALTER TABLE runners ADD COLUMN connected_from TEXT;
