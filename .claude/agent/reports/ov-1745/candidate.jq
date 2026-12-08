# Turn a published push-then-CI workflow bundle into candidate-first (ov-1745).
#   farcooler workflow bundle <workspace> | jq -f candidate.jq > bundle.json
.definition.groups.landing.steps |= (
  (map(.id) | if index("candidate") then error("already candidate-first") else . end) as $_
  | (map(select(.id == "fold"))[0]) as $fold
  | (map(select(.id == "ci"))[0]) as $ci
  | (map(select(.id == "push"))[0]) as $push
  | if ($fold and $ci and $push) then . else error("expected fold, ci and push steps") end
  | map(select(.id != "ci" and .id != "push"))
  | (map(.id) | index("fold")) as $at
  | .[:$at + 1]
    + [$fold
       | del(.routes, .limit)
       | .id = "candidate" | .kind = "PushCandidate"
       | .operation.adapter_version = "coding-push-candidate/v1"]
    + .[$at + 1:]
    # A red candidate halves the group, as a red gate does, and never reaches the push.
    + [$ci | .routes.rejected = {"Split": {"step": "base", "otherwise": "Fail"}}, $push]
)
