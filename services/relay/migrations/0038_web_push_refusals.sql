-- What a push service said when it didn't take a Web Push (ov-1556). One row
-- per account, service and status, so a push refused all day is one row with a
-- count. `host` is the service's name only: never the subscription's address,
-- which is a capability, and never a key. `status` 0 is a send that got no
-- answer, and `host` '' is a fault of the relay's own key. `last_at` is in
-- milliseconds. Outlives the subscription, which is removed on 404 and 410.
CREATE TABLE web_push_refusals (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  host TEXT NOT NULL,
  status INTEGER NOT NULL,
  reason TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, host, status)
);
