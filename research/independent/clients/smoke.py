"""Synthetic wire check only; no model, source code, accounts, or user sessions."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
from socketserver import TCPServer
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import time
from unittest.mock import patch

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))
import opencode_client as client

NAMES = ("lab_begin", "lab_read", "lab_finish", "not_permitted")


def schema(name):
    fields = {"receipt": {"type": "string"}} if name == "lab_finish" else {}
    return {
        "name": name, "description": "Test-only " + name,
        "inputSchema": {"type": "object", "properties": fields,
                        "required": list(fields), "additionalProperties": False},
    }


def mcp(root):
    receipt = secrets.token_hex(8)
    (root / "mcp.pid").write_text(str(os.getpid()))
    for line in sys.stdin:
        msg = json.loads(line)
        method = msg["method"]
        detail = {"method": method}
        if method == "initialize":
            detail["isolated"] = all(
                os.environ.get(k, "").startswith(str(root / "profile"))
                for k in ("HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME")
            ) and not any(k in os.environ for k in (
                "LAB_PARENT_MARKER", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "NODE_OPTIONS",
            ))
            result = {"protocolVersion": msg["params"]["protocolVersion"],
                      "capabilities": {"tools": {}},
                      "serverInfo": {"name": "wire-smoke", "version": "1.0"}}
        elif method == "tools/list":
            result = {"tools": [schema(name) for name in NAMES]}
        elif method == "tools/call":
            name = msg["params"]["name"]
            detail["tool"] = name
            if name == "lab_begin":
                value = "receipt=" + receipt
            elif name == "lab_finish":
                detail["match"] = msg["params"]["arguments"] == {"receipt": receipt}
                value = "accepted" if detail["match"] else "invalid"
            else:
                value = "unused"
            result = {"content": [{"type": "text", "text": value}]}
        else:
            result = {}
        with (root / "rpc.jsonl").open("a", encoding="utf-8") as file:
            print(json.dumps(detail), file=file)
        if method == "tools/call" and (root / "stall").exists():
            time.sleep(15)
        if "id" in msg:
            print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}), flush=True)


def delta(round_no, messages):
    if round_no == 3:
        return {"role": "assistant", "content": "done"}, "stop"
    name = "kairos_lab_begin" if round_no == 1 else "kairos_lab_finish"
    args = {}
    if round_no == 2:
        args["receipt"] = messages[-1]["content"].split("receipt=")[-1]
    return {"role": "assistant", "tool_calls": [
        {"index": 0, "id": "call_" + str(round_no), "type": "function",
         "function": {"name": name, "arguments": json.dumps(args)}}
    ]}, "tool_calls"


class Loopback(ThreadingHTTPServer):
    # Avoid the implicit reverse-DNS lookup in HTTPServer.server_bind.
    def server_bind(self):
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address


class DenyProxy(BaseHTTPRequestHandler):
    def handle(self):
        # Count attempted connections only. Never follow requests or log destinations.
        self.server.attempts += 1


class MockProvider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        body = json.loads(raw)
        messages = body["messages"]
        tools = [t["function"]["name"] for t in body.get("tools", [])]
        row = {
            "route_ok": self.path == "/v1/chat/completions", "stream": body["stream"],
            "include_usage": body.get("stream_options", {}).get("include_usage"),
            "model_ok": body["model"] == "wire-test", "auth": "Authorization" in self.headers,
            "request_bytes": len(raw), "tools": tools, "roles": [m["role"] for m in messages],
            "results": [len(m["content"]) for m in messages if m["role"] == "tool"],
            "accepted": messages[-1]["content"] == "accepted",
            "temperature": body.get("temperature"), "max_tokens": body.get("max_tokens"),
            "system_chars": len(messages[0]["content"]),
        }
        self.server.rows.append(row)
        n = len(self.server.rows)
        if n > 3 or set(tools) != set(client.TOOLS) or self.server.block_after < n:
            self.send_error(400)
            return
        content, finish = delta(n, messages)
        if self.server.disallowed:
            content["tool_calls"][0]["function"]["name"] = "kairos_not_permitted"
        def chunk(update, reason=None):
            return {"id": f"chatcmpl-{n}", "object": "chat.completion.chunk",
                    "created": int(time.time()), "model": "wire-test",
                    "choices": [{"index": 0, "delta": update, "finish_reason": reason}]}
        last = chunk({}, finish)
        last["usage"] = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
        text = "".join("data: " + json.dumps(item) + "\n\n" for item in (chunk(content), last))
        data = (text + "data: [DONE]\n\n").encode()
        row["response_bytes"] = len(data)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def probe(block_after=3, timeout=30, disallowed=False, stall=False):
    with TemporaryDirectory(prefix="oc-", dir=BASE) as temp:
        root = Path(temp)
        repo = root / "repo"
        repo.mkdir()
        home = root / "profile"
        if stall:
            (root / "stall").touch()
        with Loopback(("127.0.0.1", 0), MockProvider) as provider:
            provider.rows = []
            provider.block_after = block_after
            provider.disallowed = disallowed
            worker = Thread(target=provider.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
            worker.start()
            try:
                res = client.run(home, repo, f"http://127.0.0.1:{provider.server_port}/v1",
                                 "wire-test", [sys.executable, "-I", "-B", str(Path(__file__).resolve()),
                                               "--mcp", str(root)],
                                 "Use lab_begin and pass the receipt to lab_finish.", timeout=timeout)
            finally:
                provider.shutdown()
                worker.join()
        rpc = root / "rpc.jsonl"
        methods = [json.loads(s) for s in rpc.read_text().splitlines()] if rpc.exists() else []
        report = {
            "kind": "synthetic-wire-only", "version": client.VERSION,
            "result": res, "requests": provider.rows, "mcp": methods,
            "profile_db": (home / "data" / "opencode" / "opencode.db").is_file(),
            "repo_unchanged": not any(repo.iterdir()),
            "node_modules": any(home.rglob("node_modules")),
        }
        if stall and (root / "mcp.pid").exists():
            import ctypes
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.OpenProcess.restype = ctypes.c_void_p
            handle = kernel.OpenProcess(0x100000, False, int((root / "mcp.pid").read_text()))
            if handle:
                report["child_exited"] = kernel.WaitForSingleObject(ctypes.c_void_p(handle), 1000) == 0
                kernel.CloseHandle(ctypes.c_void_p(handle))
            else:
                report["child_exited"] = ctypes.get_last_error() == 87
        print(json.dumps(report), flush=True)
        return report


def check_rejections():
    with TemporaryDirectory(prefix="oc-", dir=BASE) as temp:
        root = Path(temp)
        repo = root / "repo"
        repo.mkdir()
        home = root / "profile"
        valid = "http://127.0.0.1:1234/v1"
        def launch(url, server):
            client.run(home, repo, url, "wire-test", server, "test")
        rejected = 0
        for url, server in [
            ("https://127.0.0.1:1234/v1", [sys.executable]),
            ("http://127.0.0.1:65536/v1", [sys.executable]),
            ("http://127.0.0.1:1234/v1?extra", [sys.executable]),
            ("http://localhost:1234/v1", [sys.executable]),
            (valid, ["relative.exe"]),
            (valid, [sys.executable, "{file:example}"]),
            (valid, [sys.executable, "{env:example}"]),
        ]:
            try:
                launch(url, server)
            except ValueError:
                rejected += 1
        assert rejected == 7 and not home.exists()
        home.mkdir()
        marker = home / "marker"
        marker.write_text("untouched")
        try:
            launch(valid, [sys.executable])
        except FileExistsError:
            rejected += 1
        assert rejected == 8 and marker.read_text() == "untouched"
        print(json.dumps({"kind": "preflight", "rejected": rejected}), flush=True)


def check_proxy():
    # Run an additional profile with an observable, non-forwarding loopback proxy.
    original = client._prepare
    with Loopback(("127.0.0.1", 0), DenyProxy) as server:
        server.attempts = 0
        def prepare(home):
            env = original(home)
            for k in env:
                if env[k] == "http://127.0.0.1:1":
                    env[k] = f"http://127.0.0.1:{server.server_port}"
            return env
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        worker.start()
        try:
            with patch.object(client, "_prepare", prepare):
                report = probe()
        finally:
            server.shutdown()
            worker.join()
        print(json.dumps({"kind": "proxy-observation", "connections": server.attempts}), flush=True)
        assert report["result"]["completed"] and server.attempts == 0


def checks():
    check_rejections()
    check_proxy()
    blocked = probe(block_after=1)
    assert not blocked["result"]["completed"] and blocked["result"]["exit"] == 1
    assert len(blocked["requests"]) == 2 and blocked["result"]["calls"] == ["lab_begin"]
    denied = probe(block_after=1, disallowed=True)
    assert not denied["result"]["completed"] and not denied["result"]["calls"]
    assert all(item["method"] != "tools/call" for item in denied["mcp"])
    stalled = probe(stall=True, timeout=7)
    assert stalled["result"]["exit"] == 124 and stalled["result"]["timeout"]
    assert any(item.get("tool") == "lab_begin" for item in stalled["mcp"])
    assert stalled["child_exited"]


if __name__ == "__main__":
    if sys.argv[1:2] == ["--mcp"]:
        mcp(Path(sys.argv[2]))
    else:
        os.environ["LAB_PARENT_MARKER"] = "synthetic"
        report = probe()
        assert report["result"]["completed"]
        assert report["result"]["calls"] == ["lab_begin", "lab_finish"]
        assert len(report["requests"]) == 3 and report["requests"][2]["accepted"]
        assert all(row["route_ok"] and row["stream"] and row["model_ok"] and not row["auth"]
                   and set(row["tools"]) == set(client.TOOLS) for row in report["requests"])
        assert report["profile_db"] and report["repo_unchanged"] and not report["node_modules"]
        assert any(call["method"] == "tools/list" for call in report["mcp"])
        assert report["mcp"][0]["isolated"]
        assert [item.get("match") for item in report["mcp"] if item.get("tool") == "lab_finish"] == [True]
        if "--checks" in sys.argv:
            checks()
