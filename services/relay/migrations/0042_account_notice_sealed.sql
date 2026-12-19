-- What a runner's wake is about, sealed to the owner's browsers (ov-1926).
--
-- `sealed` is a JSON list of `{k, c}`: `k` the fingerprint of a browser's
-- session key (ov-1899), `c` base64url ciphertext that only the notice key
-- enrolled beside it can open (crates/daemon `push::notice_seal`). The relay
-- checks its shape, keeps it and hands it back; it can't read it. NULL for a
-- notice with nothing sealed, which a browser shows in the relay's words.
--
-- `source` is the runner row whose notice it is, so each runner's newest
-- needs-you notice is kept rather than one runner's replacing another's.
-- NULL for the relay's own notices and for rows from before this file.
--
-- Additive only: two nullable columns the previous worker never names.
ALTER TABLE account_notices ADD COLUMN sealed TEXT;
ALTER TABLE account_notices ADD COLUMN source TEXT;
