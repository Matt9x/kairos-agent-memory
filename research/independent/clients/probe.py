"""Synthetic Codex protocol checks only. No model, live account, persistent data or scoring."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
from unittest.mock import patch

BASE = Path(__file__).resolve().parent
TOOLS = ["lab_begin", "lab_read", "lab_finish"]


def stub(mode):
    # Every answer is computed in memory. Without readOnlyHint a call must be denied.
    nonce = secrets.token_hex(10)
    initialized = listed = False
    for line in sys.stdin:
        message = json.loads(line)
        method = message["method"]
        if "id" not in message:
            continue
        if method == "initialize":
            initialized = True
            result = {"protocolVersion": message["params"]["protocolVersion"],
                      "capabilities": {"tools": {}},
                      "serverInfo": {"name": "test", "version": "1.0.0"}}
        elif method == "tools/list":
            listed = initialized
            tools = []
            for name in TOOLS + ["not_allowed"]:
                props = {} if name != "lab_finish" else {"receipt": {"type": "string"}}
                tool = {"name": name, "description": "Synthetic tool",
                        "inputSchema": {"type": "object", "properties": props,
                                        "required": list(props), "additionalProperties": False}}
                if mode != "unmarked":
                    tool["annotations"] = {"readOnlyHint": True, "destructiveHint": False,
                                           "openWorldHint": False}
                tools.append(tool)
            result = {"tools": tools}
        elif method == "tools/call":
            if not listed or any(k in os.environ for k in ("OPENAI_API_KEY", "CODEX_API_KEY", "LAB_TEST_SENTINEL")):
                raise RuntimeError("Session isolation failed")
            params = message["params"]
            name = params["name"]
            if name == "lab_begin":
                text = "receipt=" + nonce
                if mode == "stall":
                    text += " pid=" + str(os.getpid())
            elif name == "lab_read":
                if mode == "stall":
                    Event().wait(20)
                text = "fixture_loaded"
            elif name == "lab_finish" and params["arguments"] == {"receipt": nonce}:
                text = "receipt_confirmed"
            else:
                text = "rejected"
            result = {"content": [{"type": "text", "text": text}]}
        else:
            result = {}
        print(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": result}), flush=True)


class Loopback(ThreadingHTTPServer):
    def handle_error(self, request, address):
        self.failed = True


class Proxy(BaseHTTPRequestHandler):
    def handle(self):
        self.server.attempts += 1


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path != "/v1/responses" or "Authorization" in self.headers or "Cookie" in self.headers:
            self.send_error(403)
            return
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        data = json.loads(raw)
        tools = data["tools"]
        names = [u["name"] for t in tools if t.get("name") == client.NAMESPACE for u in t["tools"]]
        extras = [t["name"] for t in tools if t.get("name") != client.NAMESPACE]
        allowed = {"list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource", "message_user"}
        if (sorted(names) != sorted(TOOLS) or not set(extras) <= allowed
                or not data["stream"] or data["model"] != "fixture"):
            self.send_error(400)
            return
        seen = [part for part in data["input"] if part["type"] == "function_call_output"]
        n = len(seen)
        if n > len(TOOLS) or n != len(self.server.rows):
            self.send_error(400)
            return
        texts = [p["text"] for part in seen for p in part["output"] if p["type"] == "input_text"]
        pid = re.search(r"pid=([0-9]+)", "\n".join(texts))
        if self.server.mode == "stall" and pid:
            self.server.child = int(pid[1])
        match = re.search(r"receipt=([a-f0-9]{20})", "\n".join(texts))
        row = {"results": n, "receipt": bool(match), "request_bytes": len(raw),
            "type_counts": [len(part["output"]) for part in seen],
            "input_chars": [len(t) for t in texts],
            "read": any("fixture_loaded" in value for value in texts),
            "confirmed": any("receipt_confirmed" in value for value in texts)}
        self.server.rows.append(row)
        self.server.helpers = sorted(extras)
        if self.server.mode == "reject" and n > 0:
            self.send_error(400)
            return
        if n < len(TOOLS) and (not n or (match and self.server.mode != "unmarked")):
            arguments = {"receipt": match[1]} if TOOLS[n] == "lab_finish" else {}
            item = {"type": "function_call", "namespace": client.NAMESPACE, "name": TOOLS[n],
                    "arguments": json.dumps(arguments), "id": f"fc_{n}", "call_id": f"call_{n}"}
        else:
            item = {"type": "message", "id": "msg_1", "role": "assistant",
                    "content": [{"type": "output_text", "text": "done"}]}
        body = client.sse_response(f"resp_{n}", item)
        row["response_bytes"] = len(body)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def child_exited(pid):
    import ctypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = ctypes.c_void_p
    handle = kernel.OpenProcess(0x100000, False, pid)  # SYNCHRONIZE
    if not handle:
        return ctypes.get_last_error() == 87  # ERROR_INVALID_PARAMETER, process no longer exists
    try:
        return kernel.WaitForSingleObject(ctypes.c_void_p(handle), 1000) == 0
    finally:
        kernel.CloseHandle(ctypes.c_void_p(handle))


def probe(mode="readonly", timeout=30):
    with TemporaryDirectory(prefix="synthetic-", dir=BASE) as directory:
        root = Path(directory).resolve()
        repo = root / "repo"
        repo.mkdir()
        home = root / "home"
        with Loopback(("127.0.0.1", 0), Provider) as provider:
            provider.mode = mode
            provider.failed = False
            provider.child = None
            provider.helpers = []
            provider.rows = []
            worker = Thread(target=provider.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
            worker.start()
            try:
                res = client.run(home, repo, f"http://127.0.0.1:{provider.server_port}/v1",
                    "fixture", [sys.executable, "-I", "-B", str(Path(__file__).resolve()), "--mcp", mode],
                    "Test the synthetic fixture", timeout)
            finally:
                provider.shutdown()
                worker.join()
        report = {"kind": "synthetic-wire-only", "version": client.VERSION,
                  "mode": mode, "result": res, "requests": provider.rows,
                  "extra_helpers": provider.helpers,
                  "repo_unchanged": not any(repo.iterdir()),
                  "no_history_or_auth": not any(home.rglob("*.jsonl")) and not any(home.rglob("auth.json"))}
        if mode == "stall":
            report["child_exited"] = bool(provider.child and child_exited(provider.child))
        print(json.dumps(report), flush=True)
        assert not provider.failed and report["repo_unchanged"] and report["no_history_or_auth"]
        return report


def preflight():
    with TemporaryDirectory(prefix="preflight-", dir=BASE) as directory:
        root = Path(directory)
        home, repo = root / "home", root / "repo"
        repo.mkdir()
        valid = "http://127.0.0.1:1234/v1"
        options = dict(home=home, repo=repo, url=valid, model="fixture", server=[sys.executable], prompt="test")
        rejected = 0
        with patch.object(client, "_program", side_effect=AssertionError("Invalid input started a CLI")):
            for override in ({"url": "http://localhost:1234/v1"}, {"url": "http://127.0.0.1:65536/v1"},
                             {"url": valid + "?other"}, {"url": "https://127.0.0.1:1234/v1"},
                             {"server": ["relative.exe"]}, {"server": []}, {"prompt": " "},
                             {"model": ""}, {"timeout": 0}, {"home": repo / "nested"}):
                try:
                    client.run(**(options | override))
                except ValueError:
                    rejected += 1
            assert not home.exists()
            home.mkdir()
            try:
                client.run(**options)
            except FileExistsError:
                rejected += 1
            assert not any(home.iterdir())
            (repo / ".codex").mkdir()
            try:
                client.run(**(options | {"home": root / "unused"}))
            except ValueError:
                rejected += 1
        for namespace, name in [(client.NAMESPACE, "not_allowed"), ("message_user", "request_user_input"),
                                (None, "list_mcp_resources")]:
            try:
                client.sse_response("resp", {"type": "function_call", "namespace": namespace, "name": name})
            except ValueError:
                rejected += 1
        assert rejected == 15
        print(json.dumps({"kind": "preflight", "rejected": rejected}), flush=True)


def check_proxy():
    # Observe proxy-aware traffic while rejecting all requests, with no forwarding or logging.
    original = client._environment
    with Loopback(("127.0.0.1", 0), Proxy) as proxy:
        proxy.attempts = 0
        def environment(home):
            env = original(home)
            for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
                env[key] = f"http://127.0.0.1:{proxy.server_port}"
            return env
        worker = Thread(target=proxy.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        worker.start()
        try:
            with patch.object(client, "_environment", environment):
                report = probe("proxy")
        finally:
            proxy.shutdown()
            worker.join()
        print(json.dumps({"kind": "proxy-observation", "connections": proxy.attempts}), flush=True)
        assert report["result"]["completed"] and not proxy.attempts


if __name__ == "__main__":
    if sys.argv[1:2] == ["--mcp"]:
        stub(sys.argv[2])
    else:
        sys.path.insert(0, str(BASE))
        import codex_client as client
        os.environ["LAB_TEST_SENTINEL"] = "must_not_propagate"
        report = probe()
        assert report["result"]["completed"] and report["result"]["calls"] == TOOLS
        assert len(report["requests"]) == 4
        assert report["requests"][-1]["read"] and report["requests"][-1]["confirmed"]
        if "--checks" in sys.argv:
            preflight()
            rejected = probe("unmarked")
            assert len(rejected["requests"]) == 2 and not rejected["requests"][-1]["receipt"]
            assert not rejected["result"]["completed"] and not rejected["result"]["calls"]
            assert rejected["result"]["errors"] == ["unexpected-or-failed-tool"]
            denied = probe("reject")
            assert len(denied["requests"]) == 2 and not denied["result"]["completed"]
            assert denied["result"]["calls"] == ["lab_begin"]
            check_proxy()
            expired = probe("stall", timeout=7)
            assert len(expired["requests"]) == 2 and expired["child_exited"]
            assert not expired["result"]["completed"] and expired["result"]["timeout"]
