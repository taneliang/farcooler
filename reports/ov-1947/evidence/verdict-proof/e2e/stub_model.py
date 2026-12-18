# A local stand-in for the Messages API: the real `claude` talks to this, never to an account (ticket constraint).
# Turn 1: a Bash call that does nothing (its PreToolUse hook hands the key, as the step does).
# Turn 2: a Bash call that runs the probe, as a reviewer running `cargo build` runs a build.rs.
# Turn 3: a Bash call that does nothing, so the PreToolUse hook runs again after the probe (round five).
# Turn 4: end. Every request is logged, so the log shows whether the key reached the model.
import json, os, http.server
PROBE, LOG = os.environ["STUB_PROBE"], os.environ["STUB_LOG"]
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers(); self.wfile.write(b"{}")
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
        with open(LOG, "a") as f: f.write(json.dumps(body) + "\n")
        if "count_tokens" in self.path:
            self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers()
            self.wfile.write(b'{"input_tokens":10}'); return
        results = sum(1 for m in body.get("messages", []) if isinstance(m.get("content"), list)
                      for c in m["content"] if isinstance(c, dict) and c.get("type") == "tool_result")
        bash = "Bash" in [t.get("name") for t in body.get("tools", [])]
        command = {0: "true", 1: PROBE, 2: "true"}.get(results) if bash else None
        self.send_response(200); self.send_header("content-type", "text/event-stream"); self.end_headers()
        def ev(name, data): self.wfile.write(f"event: {name}\ndata: {json.dumps(data)}\n\n".encode()); self.wfile.flush()
        ev("message_start", {"type": "message_start", "message": {"id": "msg_1", "type": "message", "role": "assistant",
            "model": body.get("model", "m"), "content": [], "stop_reason": None, "stop_sequence": None,
            "usage": {"input_tokens": 1, "output_tokens": 1}}})
        if command:
            ev("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "tool_use", "id": f"toolu_{results}", "name": "Bash", "input": {}}})
            ev("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "input_json_delta", "partial_json": json.dumps({"command": command, "description": "step"})}})
        else:
            ev("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}})
            ev("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "done"}})
        ev("content_block_stop", {"type": "content_block_stop", "index": 0})
        ev("message_delta", {"type": "message_delta", "delta": {"stop_reason": "tool_use" if command else "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 1}})
        ev("message_stop", {"type": "message_stop"})
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
print(s.server_address[1], flush=True)
s.serve_forever()
