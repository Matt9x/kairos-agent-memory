"""Codex exec driver for generated fixtures, a trusted loopback adapter and a read-only MCP."""
import functools
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import time


VERSION = "0.177.3"
EXE_SHA256 = "93964f27dbf1e66e88abb933a8dc31e8e8985228ed3a12d001edff8753d082c2"
NAMESPACE = "mcp__kairos"
TOOLS = ("lab_begin", "lab_read", "lab_finish")


@functools.lru_cache(maxsize=2)
def _check_program(path, size, mtime):
    # Tool namespaces and supported flags differ across CLI versions.
    with path.open("rb") as binary:
        if hashlib.file_digest(binary, "sha256").hexdigest() != EXE_SHA256:
            raise RuntimeError("Codex binary differs from the tested Windows build")
    return path


def _program():
    cli = shutil.which("codex.exe")
    if os.name != "nt" or not cli:
        raise RuntimeError("Native Windows Codex CLI 0.177.3 required")
    binary = Path(cli).resolve(strict=True)
    st = binary.stat()
    return _check_program(binary, st.st_size, st.st_mtime_ns)


def sse_response(rid: str, item: dict) -> bytes:
    """One complete Responses API stream for the configured loopback adapter."""
    # Even with all command tools off, exec advertises resource helpers and user input.
    # Never turn a model suggestion for one of those into a wire command.
    if item.get("type") == "function_call":
        if item.get("namespace") != NAMESPACE or item.get("name") not in TOOLS:
            raise ValueError("Unexpected tool")
    elif item.get("type") != "message" or item.get("role") != "assistant":
        raise ValueError("Unexpected response type")
    events = [
        {"type": "response.created", "response": {"id": rid, "status": "in_progress"}},
        {"type": "response.output_item.done", "output_index": 0, "item": item},
        {"type": "response.completed", "response": {"id": rid, "status": "completed", "output": [item]}},
    ]
    return "".join("event: " + event["type"] + "\ndata: " + json.dumps(event) + "\n\n"
                   for event in events).encode("utf-8")


def _environment(home):
    system = Path(os.environ["SYSTEMROOT"])
    env = {"SYSTEMROOT": str(system), "WINDIR": str(system), "SYSTEMDRIVE": system.drive,
           "COMSPEC": str(system / "System32" / "cmd.exe"), "PATHEXT": ".COM;.EXE;.BAT;.CMD",
           "PATH": str(system / "System32"), "USERNAME": "lab"}
    profile = home / "profile"
    for name, path in {
        "CODEX_HOME": home / "codex", "HOME": profile, "USERPROFILE": profile,
        "APPDATA": profile / "Roaming", "LOCALAPPDATA": profile / "Local",
        "XDG_CONFIG_HOME": profile / "config", "XDG_CACHE_HOME": profile / "cache",
        "XDG_STATE_HOME": profile / "state", "XDG_DATA_HOME": profile / "data",
        "TEMP": home / "tmp", "TMP": home / "tmp", "TMPDIR": home / "tmp",
    }.items():
        path.mkdir(parents=True, exist_ok=True)
        env[name] = str(path)
    env.update(HOMEDRIVE=profile.drive, HOMEPATH=str(profile)[len(profile.drive):],
               GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
               GIT_TERMINAL_PROMPT="0", PYTHONNOUSERSITE="1", PYTHONDONTWRITEBYTECODE="1",
               PYTHONUTF8="1", DO_NOT_TRACK="1", OTEL_SDK_DISABLED="true",
               NPM_CONFIG_OFFLINE="true", NPM_CONFIG_IGNORE_SCRIPTS="true",
               NPM_CONFIG_CACHE=str(home / "npm-cache"), NPM_CONFIG_USERCONFIG=os.devnull,
               HTTP_PROXY="http://127.0.0.1:1", HTTPS_PROXY="http://127.0.0.1:1",
               ALL_PROXY="http://127.0.0.1:1", NO_PROXY="127.0.0.1")
    return env


def _config(repo, url, model, server, env):
    def q(value):
        return json.dumps(value, ensure_ascii=False)
    disabled = """api_key_model_discovery apps browser_use code_mode computer_use
        daemon_auto_start daemon_updates enable_request_compression goals hooks
        image_generation mcp_connection_sharing mcp_lazy_stdio_startup memories
        model_catalog_lookup multi_agent_v2 plugins remote_plugin
        shell_snapshot shell_tool skill_mcp_dependency_install sleep_tool
        system_proxy_fallback unified_exec view_image workspace_dependencies""".split()
    features = "\n".join(f"{name} = false" for name in disabled)
    return f"""model = {q(model)}
model_provider = "lablocal"
approval_policy = "never"
sandbox_mode = "read-only"
web_search = "disabled"
project_doc_max_bytes = 0
project_root_markers = []
check_for_update_on_startup = false
cli_auth_credentials_store = "file"
mcp_oauth_credentials_store = "file"
history.persistence = "none"
analytics.enabled = false
feedback.enabled = false
otel.metrics_exporter = "none"
otel.exporter = "none"
otel.trace_exporter = "none"
skills.bundled.enabled = false
skills.include_instructions = false
agents.enabled = false
[windows]
sandbox = "unelevated"
[features]
{features}
skip_host_skill_discovery = true
[model_providers.lablocal]
name = "Local lab"
base_url = {q(url)}
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
[mcp_servers.kairos]
command = {q(server[0])}
args = {q(server[1:])}
cwd = {q(str(repo))}
env_vars = {q(list(env))}
enabled_tools = {q(TOOLS)}
default_tools_approval_mode = "writes"
required = true
startup_timeout_sec = 15
tool_timeout_sec = 30
"""


def _summary(code, out, err, started):
    calls, errors = [], []
    finished = False
    warnings = 0
    for line in out.splitlines():
        if not line.strip():
            continue
        try:
            event = json.loads(line)
        except ValueError:
            errors.append("unrecognized-stdout")
            continue
        kind = event.get("type")
        if kind == "turn.completed":
            finished = True
        elif kind in ("turn.failed", "error"):
            errors.append("client-error")
        elif kind == "item.completed":
            item = event.get("item", {})
            if item.get("type") == "mcp_tool_call":
                if (item.get("server") != "kairos" or item.get("tool") not in TOOLS
                        or item.get("status") != "completed" or item.get("error")):
                    errors.append("unexpected-or-failed-tool")
                else:
                    calls.append(item["tool"])
            elif item.get("type") == "error":
                # This version emits startup notices as 'error' items before turn.started.
                if item.get("message", "").startswith(("Model metadata for `",
                        "Under-development features enabled: skip_host_skill_discovery.")):
                    warnings += 1
                else:
                    errors.append("client-error")
            elif item.get("type") not in ("agent_message", "reasoning"):
                errors.append("unexpected-client-event")
    return {
        "exit": code, "ms": round((time.monotonic() - started) * 1000),
        "completed": bool(code == 0 and finished and not errors),
        "calls": calls, "steps": len(calls) + int(finished), "errors": errors,
        "timeout": code == 124, "stderr_bytes": len(err), "stdout_bytes": len(out),
        "warnings": warnings,
    }


def run(home: Path, repo: Path, url: str, model: str, server: list[str], prompt: str,
        timeout: int = 120) -> dict:
    """Launch once, refusing reused profiles and any non-loopback provider address."""
    started = time.monotonic()
    match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/v1", url)
    if not match or not 1 <= int(match[1]) <= 65535:
        raise ValueError("Expected an IPv4 loopback provider with /v1")
    if not prompt.strip() or not model.strip() or timeout <= 0:
        raise ValueError("A model, prompt and positive timeout are required")
    if not server or any(str(p).startswith(("//", "\\\\")) for p in (home, repo, server[0])):
        raise ValueError("Expected a local fixture and command")
    if not Path(server[0]).is_absolute() or not Path(server[0]).is_file():
        raise ValueError("Expected an absolute MCP executable path")
    repo, home = Path(repo).resolve(), Path(home).resolve()
    if not repo.is_dir() or home.is_relative_to(repo) or any(repo.glob(".env*")) or any(
            (repo / name).exists() for name in (".codex", ".agents", "AGENTS.md", "AGENTS.override.md")):
        raise ValueError("Expected an isolated generated fixture")
    if home.exists():
        raise FileExistsError("Expected an unused home")
    cli = _program()
    from windows_job import execute
    home.mkdir(parents=True)
    env = _environment(home)
    with (Path(env["CODEX_HOME"]) / "config.toml").open("x", encoding="utf-8") as out:
        out.write(_config(repo, url, model, server, env))
    args = [str(cli), "--no-daemon", "exec", "--ephemeral", "--strict-config", "--skip-git-repo-check",
            "--sandbox", "read-only", "--json", "--color", "never", "-"]
    return _summary(*execute(args, repo, env, prompt, timeout), started)
