"""Guarded arm only. All five comparator arms retain the first study's desktop runner."""
import os, re, time, sys, shutil, zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'independent'))
from desktop import (ProcessWatch, lab, commit, stage, isolated, validate, require, atomic,
                     identity, check_files, digest, LIMIT)
LOCK='3692aaed7418adefb3458297790cc2054d3e5ef2ab24f4dda410a1115f222408'

def verify_pack(pack):
    vsix = pack / "kairos-call-memory.vsix"
    require(digest(vsix.read_bytes()) == LOCK, "unrecognized VSIX")
    with zipfile.ZipFile(vsix) as archive:
        expected = {p for p in archive.namelist() if p.startswith("extension/") and not p.endswith("/")}
        files = {p.relative_to(pack).as_posix() for p in (pack / "extension").rglob("*") if p.is_file()}
        require(expected == files and all((pack / p).read_bytes() == archive.read(p) for p in expected),
                "development extension differs from locked VSIX")


def callback_once(home, phase, arm, entry, row, callback, watch):
    key, root = entry["id"], home / "fixture"
    bridge = home / phase
    response = bridge / (key + ".response.json")
    try:
        watch.observe(bridge, phase=="seed" or not entry.get("declined") or entry.get("currentOnly"))
        observed = lab.load(bridge / (key + ".request.json"))
        require(observed["id"] == key and observed["phase"] == phase, "unexpected bridge request")
        delivered = observed["packet"] is not None
        require(observed["lens"] == delivered and (not delivered or phase=="receive"),"guarded event")
        if phase=="receive":
            require(observed["currentOnly"]==entry["currentOnly"],"fallback identity")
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
    control = {"phase": phase, "candidate": True, "guarded": True, "entries": entries}
    if not installed and control["candidate"]:
        control.update(node=shutil.which("node.exe"), python=sys.executable)
        require(control["node"] is not None, "node.exe unavailable")
    lab.put(home / (phase + ".json"), control)
    ext = home / "driver" if installed else pack / "extension"
    args = [str(lab.executable()), "--user-data-dir=" + str(home / "profile"),
            "--extensions-dir=" + str(home / "extensions"), "--skip-release-notes", "--skip-welcome",
            "--disable-telemetry", "--disable-updates", "--disable-background-networking",
            "--disable-gpu", "--new-window", "--disable-workspace-trust",
            "--extensionDevelopmentPath=" + str(ext), "--extensionTestsPath=" + str(HERE / "guarded.cjs"),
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
        if event["guardDeclined"]:
            require(code is not None and event["checkedProposal"]==digest(code.encode())
                    and not event["callValidated"] and phase=="receive","missing refusal")
            code=None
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
    require(arm=="guarded" and ids and len(set(ids)) == len(ids)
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
        item["declined"]=not old_event["registered"]
        item["currentOnly"]=old_event["currentOnly"]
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
