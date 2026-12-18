# Stands in for the engine's PreToolUse hook: on the first call it gives the key as additional context, as
# `verdict_key::review_tool_reply` does, and it records that it ran and could see the step's socket.
import json, os, sys
engine, key = sys.argv[1], sys.argv[2]
json.load(sys.stdin)
given = os.path.join(engine, "key-given")
with open(os.path.join(engine, "hook.log"), "a") as f:
    f.write(f"hook ran; socket visible: {os.path.exists(os.path.join(engine, 'n.sock'))}\n")
if not os.path.exists(given):
    open(given, "w").close()
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
        "additionalContext": f"Your review's verdict key is {key}. Give it as a tool call of its own."}}))
