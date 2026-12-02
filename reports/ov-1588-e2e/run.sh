#!/bin/bash
# ov-1588 end to end: the real relay (wrangler dev, local D1), the real
# `farcooler join`, and a disposable runner daemon (web_workday_runner) whose
# authorized_keys lives here. The browser's two session steps, asking for a
# ticket and approving the matched code, are written into the relay's
# database, as is the admin's invitation (its route has its own tests).
set -uo pipefail
E="$1"; BIN="$2"; RELAY=http://127.0.0.1:8788
DB=$(find "$E/state" -name '*.sqlite' | grep -v metadata | head -1)
NODE="$HOME/.nvm/versions/node/v22.23.2/bin/node"
SHORT=/tmp/fc1588; RUN="$E/runner"; STATE="$SHORT/state"
rm -rf "$RUN" "$E/runner-state"; mkdir -p "$RUN/.ssh" "$E/runner-state"; ln -sfn "$E/runner-state" "$SHORT"
ssh-keygen -q -t ed25519 -N '' -C host -f "$RUN/host"
me=$(id -un); now=$(($(date +%s)*1000))
q() { sqlite3 "$DB" "$@"; }

FARCOOLER_TUNNEL_HELPER="$E/tunnel-helper" FARCOOLER_SSHD="$E/sshd" "$BIN/examples/web_workday_runner" "$RUN" "$STATE" "$RUN/.ssh/authorized_keys" > "$E/runner.log" 2>&1 &
RPID=$!; echo "runner pid $RPID"
for i in $(seq 60); do grep -q '^ready' "$E/runner.log" && break; sleep 1; done
grep -q '^ready' "$E/runner.log" || { echo "runner never ready"; cat "$E/runner.log"; kill $RPID; exit 1; }

q "DELETE FROM runner_invitations; DELETE FROM runner_roles; DELETE FROM daemons; DELETE FROM runners; DELETE FROM join_tickets; DELETE FROM ceremony_replies; DELETE FROM audit; DELETE FROM memberships; DELETE FROM teams; DELETE FROM accounts;"
q "INSERT INTO accounts (id, created_at, email) VALUES ('alice', $now, 'alice@acme.test'), ('bob', $now, 'bob@acme.test');
   INSERT INTO teams (id, name, personal_of, created_by, created_at) VALUES ('t-alice', 'Alice', 'alice', 'alice', $now), ('t-bob', 'Bob', 'bob', 'bob', $now), ('acme', 'Acme', NULL, 'alice', $now);
   INSERT INTO memberships (team_id, account_id, role, joined_at) VALUES ('t-alice','alice','admin',$now), ('t-bob','bob','admin',$now), ('acme','alice','admin',$now), ('acme','bob','member',$now);"

# One join: a ticket for ACCOUNT into TEAM, the command run at the runner's
# terminal (yes typed), and the person's approval once the reply is in.
join() {
  local account=$1 team=$2 label=$3
  local made; made=$("$NODE" "$E/offer.mjs" "$account" "$team" canary)
  local code ticket ceremony
  code=$(echo "$made" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).code))')
  ticket=$(echo "$made" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).ticket))')
  ceremony=$(echo "$made" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).ceremony))')
  local hash; hash=$(printf 'join-ticket:%s' "$ticket" | shasum -a 256 | cut -d' ' -f1)
  local t=$(($(date +%s)*1000))
  q "INSERT INTO join_tickets (ticket_hash, account_id, team_id, ceremony, created_at, expires_at) VALUES ('$hash', '$account', '$team', '$ceremony', $t, $((t+300000)));"
  ( printf 'yes\n' | FARCOOLER_HOME="$STATE" "$BIN/farcooler" join "$code" --relay "$RELAY" --host-key "$RUN/host.pub" --label "$label" --user "$me" > "$E/join-$account.out" 2>&1; echo "exit $?" >> "$E/join-$account.out" ) &
  local jpid=$!
  for i in $(seq 60); do [ -n "$(q "SELECT claim_hash FROM join_tickets WHERE ticket_hash='$hash' AND claim_hash IS NOT NULL")" ] && break; sleep 1; done
  q "UPDATE join_tickets SET approved_at = $(($(date +%s)*1000)) WHERE ticket_hash='$hash' AND claim_hash IS NOT NULL;"
  wait $jpid
  echo "--- farcooler join, the command $account's browser showed:"; cat "$E/join-$account.out"
}

echo "=== 1. Alice adds studio to Acme from its terminal"
join alice acme studio
RUNNER=$(q "SELECT id FROM runners WHERE name='studio'")
echo "runner $RUNNER, team $(q "SELECT team_id FROM runners WHERE id='$RUNNER'")"

echo "=== 2. Alice invites Bob to studio as a Viewer"
q "INSERT INTO runner_invitations (runner_id, account_id, level, invited_by, invited_at) VALUES ('$RUNNER', 'bob', 'viewer', 'alice', $now);"

echo "=== 3. Bob sends his command to Alice, who runs it on studio"
join bob t-bob studio

echo "=== After"
echo "roles:       $(q "SELECT account_id||':'||role FROM runner_roles WHERE runner_id='$RUNNER'")"
echo "runners:     $(q "SELECT name||' in '||team_id FROM runners")"
echo "bob tokens:  $(q "SELECT COUNT(*) FROM daemons WHERE account_id='bob'")"
echo "invitations: $(q "SELECT COUNT(*) FROM runner_invitations")"
echo "audit:       $(q "SELECT group_concat(action, ', ') FROM (SELECT action FROM audit ORDER BY id)")"
echo "browsers enrolled on studio: $(grep -c -- '--client ' "$RUN/.ssh/authorized_keys")"
kill $RPID; wait $RPID 2>/dev/null; rm -f "$SHORT"
