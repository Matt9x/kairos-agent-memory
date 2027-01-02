"""Two real VS Code processes with a synchronous, file-mediated lab callback."""
from __future__ import annotations

import ast
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import time
import zipfile

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "ide" / "vscode_lab.py"
if not BASE.exists():
    BASE = HERE.parent / "hold" / "research" / "ide" / "vscode_lab.py"
SPEC = importlib.util.spec_from_file_location("desktop_lab_support", BASE)
lab = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(lab)
LOCK = "a14308aa64773e2916539a7cd749622e033488df1c330cc1e8d546c9d1c43d75"
FILES = ("adapter.py", "policy.py")
LIMIT = 7200
ARMS = {"candidate", "none", "date", "m4", "current"}


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def identity(file):
    info = file.lstat()
    require(not file.is_symlink() and not getattr(file, "is_junction", lambda: False)(),
            "linked fixture path")
    require(stat.S_ISDIR(info.st_mode) or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1),
            "unsafe fixture entry")
    return info.st_dev, info.st_ino


def verify_pack(pack):
    vsix = pack / "kairos-call-memory.vsix"
    require(digest(vsix.read_bytes()) == LOCK, "unrecognized VSIX")
    with zipfile.ZipFile(vsix) as archive:
        expected = {p for p in archive.namelist() if p.startswith("extension/") and not p.endswith("/")}
        files = {p.relative_to(pack).as_posix() for p in (pack / "extension").rglob("*") if p.is_file()}
        require(expected == files and all((pack / p).read_bytes() == archive.read(p) for p in expected),
                "development extension differs from locked VSIX")


def isolated(home, original=lab.environment):
    env = original(home)
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_ATTR_NOSYSTEM="1",
               GIT_TERMINAL_PROMPT="0", GIT_NO_REPLACE_OBJECTS="1",
               HTTP_PROXY="http://127.0.0.1:1", HTTPS_PROXY="http://127.0.0.1:1",
               NO_PROXY="127.0.0.1", XDG_CONFIG_HOME=str(home / "home/config"),
               XDG_CACHE_HOME=str(home / "home/cache"))
    return env


# This is a private module instance. Use the same environment for local VSIX installation.
lab.environment = isolated


def commit(home, keys, phase):
    root = home / "fixture"
    empty = home / "empty"
    exe = shutil.which("git.exe")
    require(exe is not None, "Git not installed")
    env = isolated(home)
    env["GIT_TEMPLATE_DIR"] = str(empty)

    def git(*args):
        p = subprocess.run([exe, "-c", "core.hooksPath=" + str(empty), "-c", "core.autocrlf=false",
                            "-c", "core.fsmonitor=false", "-c", "commit.gpgSign=false",
                            "-c", "user.name=Kairos Fixture", "-c", "user.email=lab@example.invalid",
                            *args], cwd=root, env=env, capture_output=True, stdin=subprocess.DEVNULL,
                           timeout=60, creationflags=subprocess.CREATE_NO_WINDOW)
        require(p.returncode == 0, "isolated Git operation failed: " + args[0])
        return p.stdout.decode("utf-8").strip()

    if phase == "s1":
        require(not (root / ".git").exists(), "existing checkout")
        empty.mkdir()
        git("init", "-q", "-b", "fixture", ".")
    require(Path(git("rev-parse", "--show-toplevel")).resolve() == root, "wrong checkout")
    files = sorted(f"{key}/{name}" for key in keys for name in FILES)
    git("add", "--", *files)
    git("commit", "--quiet", "--allow-empty", "-m", "Fixture " + phase)
    require(sorted(git("ls-tree", "-r", "--name-only", "HEAD").splitlines()) == files,
            "fixture Git tree differs")
    return git("rev-parse", "--verify", "HEAD")


def stage(root, materials, keys, phase, prior=None):
    entries, state = [], {}
    for key in keys:
        folder, base = root / key, materials / key
        meta = lab.load(base / (phase + ".json"))
        require(meta["key"] == key, "material key mismatch")
        if phase == "s1":
            folder.mkdir()
            require(re.fullmatch(r"symbol:policy\.py#[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?", meta["sourceId"])
                    and meta["example"].isascii() and 0 < len(meta["example"]) <= 2048
                    and not set("\r\n\0").intersection(meta["example"]), "invalid enrollment")
            entry = {"id": key, "example": meta["example"],
                     "sourceId": meta["sourceId"].replace("policy.py#", key + "/policy.py#")}
        else:
            require(meta["id"] == key and meta["placeholder"] == "...", "invalid current task")
            require(identity(folder) == prior[key]["folder"], "fixture folder replaced")
            entry = {"id": key, "variables": meta["variables"]}
        row = state[key] = {"folder": identity(folder)}
        for name in FILES:
            src, dst = base / phase / name, folder / name
            require(src.is_file() and not src.is_symlink(), "missing regular fixture file")
            content = src.read_bytes()
            if phase == "s1":
                with dst.open("xb") as f:
                    f.write(content)
            else:
                old = prior[key][name]
                require(identity(dst) == old["identity"] and digest(dst.read_bytes()) == old["hash"],
                        "seed file changed before restart")
                # A new inode would invalidate the VSIX registration.
                with dst.open("r+b") as f:
                    f.write(content)
                    f.truncate()
                require(identity(dst) == old["identity"], "fixture inode changed")
            require(dst.read_bytes() == content, "copy mismatch")
            row[name] = {"identity": identity(dst), "hash": digest(content)}
        entries.append(entry)
    return entries, state


def validate(code, variables):
    require(type(code) is str and len(code) <= 2048 and
            re.fullmatch(r"api[ \t]*\([A-Za-z0-9_,= \t]*\)", code), "unsafe proposal")
    try:
        call = ast.parse(code, mode="eval").body
    except SyntaxError:
        raise RuntimeError("invalid proposal syntax") from None
    require(isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id == "api",
            "proposal must be one api call")
    inputs = [*call.args, *(kw.value for kw in call.keywords)]
    names = [kw.arg for kw in call.keywords]
    require(all(isinstance(v, ast.Name) and v.id in variables for v in inputs)
            and len({v.id for v in inputs}) == len(inputs) and all(names) and len(set(names)) == len(names),
            "proposal is not a simple variable mapping")


def check_files(root, key, row, observation):
    require(identity(root / key) == row["folder"], "changed case directory")
    for name, field in zip(FILES, ("docSha256", "sourceSha256")):
        path = root / key / name
        require(identity(path) == row[name]["identity"] and
                digest(path.read_bytes()) == row[name]["hash"] == observation[field],
                "changed fixture or stale editor observation")


def atomic(file, data):
    staging = file.with_suffix(".staging")
    lab.put(staging, data)
    staging.rename(file)


class ProcessWatch:
    """Keep wait-only handles acquired while this host is awaiting our first reply."""
    def __init__(self, cleanup):
        import ctypes
        from ctypes.wintypes import BOOL, DWORD, HANDLE
        self.cleanup = cleanup
        self.api = ctypes.WinDLL("kernel32", use_last_error=True)
        self.api.OpenProcess.argtypes = (DWORD, BOOL, DWORD)
        self.api.OpenProcess.restype = HANDLE
        self.api.CloseHandle.argtypes = (HANDLE,)
        self.api.WaitForSingleObject.argtypes = (HANDLE, DWORD)
        self.api.WaitForSingleObject.restype = DWORD
        self.handles = {}

    def observe(self, bridge, candidate):
        pids = lab.load(bridge / "processes.json")
        if candidate:
            pids.update(lab.load(bridge / "sidecar.json"))
        for tag in (["pid", "sidecarPid"] if candidate else ["pid"]):
            if tag in self.handles:
                continue
            pid = pids[tag]
            require(type(pid) is int and 0 < pid < 2**32, "invalid test PID")
            handle = self.api.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE only
            require(handle, "cannot observe live test process")
            self.cleanup.callback(self.api.CloseHandle, handle)
            require(self.api.WaitForSingleObject(handle, 0) == 258, "test process not running")
            self.handles[tag] = (pid, handle)

    def verify(self, receipt):
        for tag, (pid, handle) in self.handles.items():
            require(receipt[tag] == pid and self.api.WaitForSingleObject(handle, 20000) == 0,
                    "test process exit not observed")
        receipt["hostExitObserved"] = "pid" in self.handles
        receipt["sidecarExitObserved"] = True if "sidecarPid" in self.handles else None


def callback_once(home, phase, arm, entry, row, callback, watch):
    key, root = entry["id"], home / "fixture"
    bridge = home / phase
    response = bridge / (key + ".response.json")
    try:
        watch.observe(bridge, arm == "candidate" and not entry.get("declined"))
        observed = lab.load(bridge / (key + ".request.json"))
        require(observed["id"] == key and observed["phase"] == phase, "unexpected bridge request")
        delivered = phase == "receive" and arm == "candidate" and not entry.get("declined")
        require((observed["packet"] is not None) == delivered and observed["lens"] is delivered,
                "unexpected automatic delivery")
        check_files(root, key, row, observed)
        answer = callback(key, root, observed)
        require(type(answer) is dict and answer.get("id") == key, "unmatched callback response")
        if phase == "seed":
            require(answer.get("code") is None, "seed callbacks cannot propose edits")
        else:
            require(set(answer) == {"id", "code"}, "unexpected receive callback fields")
            if answer["code"] is not None:
                validate(answer["code"], entry["variables"])
        check_files(root, key, row, observed)
        atomic(response, {"id": key, "code": answer.get("code")})
        return answer.get("code")
    except BaseException:
        atomic(response, {"id": key, "error": True})
        raise


def session(home, phase, arm, pack, entries, state, callback):
    installed = phase == "receive"
    bridge = home / phase
    bridge.mkdir()
    control = {"phase": phase, "candidate": arm == "candidate", "entries": entries}
    if not installed and control["candidate"]:
        control.update(node=shutil.which("node.exe"), python=sys.executable)
        require(control["node"] is not None, "node.exe unavailable")
    lab.put(home / (phase + ".json"), control)
    ext = home / "driver" if installed else pack / "extension"
    args = [str(lab.executable()), "--user-data-dir=" + str(home / "profile"),
            "--extensions-dir=" + str(home / "extensions"), "--skip-release-notes", "--skip-welcome",
            "--disable-telemetry", "--disable-updates", "--disable-background-networking",
            "--disable-gpu", "--new-window", "--disable-workspace-trust",
            "--extensionDevelopmentPath=" + str(ext), "--extensionTestsPath=" + str(HERE / "desktop.cjs"),
            str(home / "fixture")]
    if not installed:
        args.append("--disable-extensions")
    answers = {}
    started = time.time_ns()
    with ExitStack() as cleanup, ThreadPoolExecutor(max_workers=1) as pool:
        watch = ProcessWatch(cleanup)
        process = pool.submit(lab.run_process, home, args, "code-" + phase + ".log", LIMIT)
        for entry in entries:
            key = entry["id"]
            request = bridge / (key + ".request.json")
            while not request.exists():
                if process.done():
                    process.result()
                    raise RuntimeError("editor exited without bridge request")
                time.sleep(0.02)
            answers[key] = callback_once(home, phase, arm, entry, state[key], callback, watch)
        pid, elapsed = process.result()
        result = lab.load(home / ("session-" + phase + ".json"))
        watch.verify(result)
    exited = time.time_ns()
    result.update(appPid=pid, appSessionMs=elapsed, installed=installed, startedNs=started,
                  exitedNs=exited, exitCode=0)
    require(result["extensionActive"] and result["production"] == installed and result["trusted"]
            and result["phase"] == phase and [e["id"] for e in result["events"]] == list(answers),
            "inconsistent session receipt")
    for event in result["events"]:
        key = event["id"]
        folder = home / "fixture" / key
        saved = (folder / "adapter.py").read_bytes()
        code = answers[key]
        require(event["applied"] == (code is not None) and event["fileDigest"] == digest(saved),
                "inconsistent save receipt")
        if code is not None:
            require(saved.count(code.encode()) == 1, "saved call mismatch")
            saved = saved.replace(code.encode(), b"...", 1)
        require(digest(saved) == state[key]["adapter.py"]["hash"]
                and digest((folder / "policy.py").read_bytes()) == state[key]["policy.py"]["hash"],
                "unexpected edit outside selected expression")
    return result


def paired(home: Path, pack: Path, materials: Path, ids: list[str], arm: str,
           seed_callback, receive_callback) -> dict:
    """Isolate a fixture, commit its two versions, and return both process receipts."""
    require(__debug__ and os.name == "nt", "Windows and assertions required")
    require(arm in ARMS and ids and len(set(ids)) == len(ids)
            and all(re.fullmatch(r"k[0-9a-f]{10}", k) for k in ids), "invalid batch")
    home, pack, materials = (Path(p).resolve() for p in (home, pack, materials))
    verify_pack(pack)
    lab.initialize(home, pack)
    root = home / "fixture"
    root_id = identity(root)
    profile_id = identity(home / "profile")
    first, old = stage(root, materials, ids, "s1")
    rev1 = commit(home, ids, "s1")
    a = session(home, "seed", arm, pack, first, old, seed_callback)
    require(identity(root) == root_id and identity(home / "profile") == profile_id,
            "changed workspace or profile identity")
    second, current = stage(root, materials, ids, "s2", old)
    for item,old_event in zip(second,a["events"],strict=True):
        item["declined"]=arm=="candidate" and not old_event["registered"]
    rev2 = commit(home, ids, "s2")
    lab.install(home, pack)
    b = session(home, "receive", arm, pack, second, current, receive_callback)
    require(a["pid"] != b["pid"] and a["appPid"] != b["appPid"]
            and a["exitedNs"] < b["startedNs"] and a["hostStart"] < b["hostStart"]
            and b["hostStart"] > a["exitedNs"] / 1e6 - 1000, "restart not established")
    require(identity(root) == root_id and identity(home / "profile") == profile_id and rev1 != rev2,
            "expected independent revision pair")
    a["revision"], b["revision"] = rev1, rev2
    pair = {"seed": a, "receive": b}
    lab.put(home / "pair.json", pair)
    return pair
