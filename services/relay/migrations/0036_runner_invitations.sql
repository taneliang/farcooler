-- An admin's "access" for a person on a runner (ov-1588): an invitation, and
-- only that. The owner's rule (Dec 2): the relay may remove people or lower
-- what they hold, never grant. So a row here is shown to the person it names,
-- with how to get onto the runner (sign in to it and enroll, or ask someone
-- who already uses it to add their device), and nothing reads it to admit
-- anyone: signaling still asks for a key the runner itself reported
-- (`signal.ts` `isEnrolled`), and the runner still obeys only its own
-- `authorized_keys`.
--
-- `level` is the word the inviter chose, `viewer` or `member`, shown and never
-- enforced; the runner sets a person's access itself when they are added.
--
-- Additive only: a new table the previous worker never reads or writes, and
-- every foreign key into an older table is ON DELETE CASCADE, so that
-- worker's deletes of runners and accounts still go through.
CREATE TABLE runner_invitations (
  runner_id TEXT NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  level TEXT NOT NULL CHECK (level IN ('viewer', 'member')),
  invited_by TEXT,
  invited_at INTEGER NOT NULL,
  PRIMARY KEY (runner_id, account_id)
);
CREATE INDEX runner_invitations_by_account ON runner_invitations (account_id);
