-- Which machine each runner row is, so a person and a browser can tell two
-- runners with one name apart (ov-1719, reports/ov-1719.md).
--
-- `grant_key` is `sha256("runner-grant:" + grant id)`, hex, where the grant id
-- is what a browser's grant names the runner by: `stable_host_id(install)`
-- (crates/daemon `service.rs`), which `farcooler join` seals into the grant. A
-- browser hashes its grant's id the same way and dials the one runner row
-- whose key matches, never a row picked by its name. Hashed, like
-- `install_key`, so the relay keeps nothing derived from the raw install id
-- that a reader could turn back toward its install time. Written whenever the
-- relay holds the raw install id: at register, claim and connect, and on any
-- notice that names it, so rows from before this file fill in on the
-- runner's next beat. NULL until then, and a browser falls back as before.
--
-- `host` is the computer's own host name as the runner reported it, shown on
-- the Account page beside the name a person chose. Unsigned and only shown,
-- like `name`. NULL for a runner too old to send it.
--
-- Additive only: two nullable columns the previous worker never reads or
-- writes.
ALTER TABLE runners ADD COLUMN grant_key TEXT;
ALTER TABLE runners ADD COLUMN host TEXT;
CREATE INDEX runners_by_grant ON runners (grant_key);
