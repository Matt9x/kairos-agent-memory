"""Run the installed Windows OpenCode 1.3.14 against one isolated local lab."""
from __future__ import annotations

import functools
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import time

from windows_job import execute


TOOLS = ("kairos_lab_begin", "kairos_lab_read", "kairos_lab_finish")
VERSION = "1.3.14"
EXE_SHA256 = "fd254474def7ee35f07416cf4674c361f07e7bcd9c7ffb284af21bb011066ee3"


@functools.lru_cache(maxsize=2)
def _check_program(path, size, mtime):
    # This release has specific defaults for package installation and permissions.
    with path.open("rb") as fh:
        if hashlib.file_digest(fh, "sha256").hexdigest() != EXE_SHA256:
            raise ValueError("OpenCode binary differs from the tested Windows build")
    return path


def _program():
    binary = shutil.which("opencode.exe")
    if os.name != "nt" or not binary:
        raise RuntimeError("Windows OpenCode 1.3.14 required")
    path = Path(binary).resolve(strict=True)
    stat = path.stat()
    return _check_program(path, stat.st_size, stat.st_mtime_ns)


def _prepare(home):
    home.mkdir(parents=True, exist_ok=False)
    config = home / "config" / "opencode"
    config.mkdir(parents=True)
    # OpenCode 1.3.14 writes a dependency manifest even for empty profiles.
    # A directory at the exact file path stops that write before Npm.install.
    (config / "package.json").mkdir()
    (home / "models.json").write_text("{}", encoding="utf-8")
    tmp = home / "tmp"
    tmp.mkdir()
    root = Path(os.environ["SystemRoot"])
    rg = shutil.which("rg.exe")
    if not rg:
        raise RuntimeError("A local ripgrep binary is required to avoid downloads")
    env = {
        "SystemRoot": str(root), "WINDIR": str(root),
        "COMSPEC": str(root / "System32" / "cmd.exe"),
        "PATH": os.pathsep.join([str(root / "System32"), str(Path(rg).parent)]),
        "PATHEXT": ".COM;.EXE;.BAT;.CMD",
        "HOME": str(home), "USERPROFILE": str(home), "USERNAME": "lab",
        "HOMEDRIVE": home.drive, "HOMEPATH": str(home)[len(home.drive):],
        "APPDATA": str(home / "roaming"), "LOCALAPPDATA": str(home / "local"),
        "XDG_CONFIG_HOME": str(home / "config"), "XDG_STATE_HOME": str(home / "state"),
        "XDG_CACHE_HOME": str(home / "cache"), "XDG_DATA_HOME": str(home / "data"),
        "TEMP": str(tmp), "TMP": str(tmp), "TMPDIR": str(tmp),
        "OPENCODE_TEST_HOME": str(home),
        "OPENCODE_TEST_MANAGED_CONFIG_DIR": str(home / "managed"),
        "OPENCODE_MODELS_PATH": str(home / "models.json"),
        "OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER": "true",
        "OPENCODE_PURE": "1", "CI": "1", "NO_COLOR": "1",
        "DO_NOT_TRACK": "1", "OTEL_SDK_DISABLED": "true",
        "BUN_INSTALL_CACHE_DIR": str(home / "bun"),
        "BUN_DISABLE_TRANSPILER_CACHE": "1",
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "NUL",
        "GIT_TERMINAL_PROMPT": "0", "PYTHONNOUSERSITE": "1",
        "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1",
        "NPM_CONFIG_OFFLINE": "true", "NPM_CONFIG_IGNORE_SCRIPTS": "true",
        "NPM_CONFIG_CACHE": str(home / "npm"), "NPM_CONFIG_USERCONFIG": "NUL",
        "NO_PROXY": "127.0.0.1",
    }
    for name in ("AUTOUPDATE", "MODELS_FETCH", "DEFAULT_PLUGINS", "LSP_DOWNLOAD",
                 "PROJECT_CONFIG", "CLAUDE_CODE", "EXTERNAL_SKILLS", "AUTOCOMPACT",
                 "PRUNE", "TERMINAL_TITLE", "EMBEDDED_WEB_UI"):
        env["OPENCODE_DISABLE_" + name] = "1"
    for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NPM_CONFIG_REGISTRY",
                "OPENCODE_MODELS_URL", "BUN_CONFIG_REGISTRY"):
        env[key] = "http://127.0.0.1:1"
    return env


def _config(url, model, server):
    permission = {"*": "deny", **dict.fromkeys(TOOLS, "allow")}
    return {
        "username": "lab", "share": "disabled", "autoupdate": False, "snapshot": False,
        "formatter": False, "lsp": False, "plugin": [],
        "experimental": {"openTelemetry": False},
        "compaction": {"auto": False, "prune": False},
        "enabled_providers": ["lab"], "model": "lab/isolated", "small_model": "lab/isolated",
        "provider": {
            "lab": {
                "name": "Loopback", "npm": "@ai-sdk/openai-compatible",
                "options": {"baseURL": url, "includeUsage": True},
                "models": {"isolated": {
                    "id": model, "name": "Isolated", "tool_call": True,
                    "temperature": True, "limit": {"context": 32768, "output": 2048},
                }},
            },
        },
        "permission": permission,
        "agent": {
            "build": {"permission": permission, "temperature": 0,
                      "prompt": "Follow the user's instructions. Use only the provided tools."},
            "title": {"disable": True}, "summary": {"disable": True},
        },
        "mcp": {"kairos": {"type": "local", "command": server, "enabled": True}},
    }


def _summary(code, out, err, start):
    calls, finishes, errors = [], [], []
    for line in out.splitlines():
        if not line.strip():
            continue
        try:
            event = json.loads(line)
        except ValueError:
            errors.append("unrecognized-stdout")
            continue
        part = event.get("part", {})
        if event.get("type") == "tool_use":
            name = part.get("tool", "")
            if name not in TOOLS or part.get("state", {}).get("status") != "completed":
                errors.append("unexpected-or-failed-tool")
            else:
                calls.append(name.removeprefix("kairos_"))
        elif event.get("type") == "step_finish":
            finishes.append(part.get("reason"))
        elif event.get("type") == "error":
            errors.append("client-error")
    return {
        "exit": code, "ms": int(1000 * (time.monotonic() - start)),
        "completed": bool(code == 0 and not errors and finishes and finishes[-1] == "stop"),
        "calls": calls, "steps": len(finishes), "errors": errors,
        "timeout": code == 124, "stderr_bytes": len(err), "stdout_bytes": len(out),
    }


def run(home: Path, repo: Path, url: str, model: str, server: list[str],
        prompt: str, timeout: int = 120) -> dict:
    """Use only a trusted synthetic repo, local provider and stdio server."""
    start = time.monotonic()
    match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/v1", url)
    if not match or int(match[1]) > 65535:
        raise ValueError("expected http://127.0.0.1:<port>/v1")
    if not server or not Path(server[0]).is_absolute() or not Path(server[0]).is_file():
        raise ValueError("expected a local absolute MCP executable")
    if not prompt.strip() or not model.strip() or timeout <= 0:
        raise ValueError("model, prompt and a positive timeout are required")
    repo = Path(repo).resolve(strict=True)
    if not repo.is_dir() or any(repo.glob(".env*")):
        raise ValueError("expected a dedicated workspace without environment files")
    config = json.dumps(_config(url, model, server), ensure_ascii=False)
    if "{file:" in config or "{env:" in config:
        raise ValueError("config interpolation is not allowed")
    program = _program()
    home = Path(home).resolve()
    env = _prepare(home)
    env["OPENCODE_CONFIG_CONTENT"] = config
    args = [str(program), "run", "--format", "json", "--title", "local-lab",
             "--agent", "build", "--model", "lab/isolated"]
    result = _summary(*execute(args, repo, env, prompt, timeout), start)
    guard = home / "config" / "opencode"
    if not (guard / "package.json").is_dir() or (guard / "node_modules").exists():
        raise RuntimeError("unexpected OpenCode package activity")
    return result
