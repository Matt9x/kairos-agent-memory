"""Local protocol exercise only. Replies are fixed and have no utility score."""
from pathlib import Path
import json
from contextlib import ExitStack
import sys
import tempfile
import uuid

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import desktop

PACK = HERE.parents[2] / "new-lab" / "locked-vsix"
TASKS = HERE.parents[2] / "ide-lab" / "tasks"
CALLS = {
    "k05714b4203": "api(hook, pass_collection=batch)",
    "k0a71b8f91f": "api(poster, filename=download_name, headers=metadata, media_type=mime)",
    "k1bc081ebc7": None,
}


def smoke(arm, stack):
    seen = []
    def seed(key, root, event):
        assert (root / ".git" / "HEAD").is_file()
        assert event["registered"] == (arm == "candidate") and event["packet"] is None
        assert event["selected"] and event["sourceSha256"] and event["docSha256"]
        seen.append(("seed", key))
        return {"id": key}

    def receive(key, root, event):
        assert event["lens"] == (arm == "candidate")
        if arm == "candidate":
            packet = event["packet"]
            assert packet["key"] == key and packet["mode"] == "binding"
            if key == "k05714b4203":
                assert packet["status"] == "changed" and "example" not in packet
            if key == "k0a71b8f91f":
                assert packet["status"] == "eligible" and packet["example"]
        else:
            assert event["packet"] is None
        seen.append(("receive", key))
        return {"id": key, "code": CALLS[key]}

    def exercise(tmp):
        root = Path(tmp) / "h"
        try:
            result = desktop.paired(root, PACK, TASKS, list(CALLS), arm, seed, receive)
        except BaseException:
            for filename in ("code-seed.log", "install.log", "code-receive.log"):
                path = root / filename
                if not path.exists():
                    continue
                raw = path.read_text(encoding="utf-8", errors="replace")
                print(filename, len(raw), flush=True)
                for line in raw.splitlines():
                    if ("desktop.cjs:" in line or "AssertionError" in line or "Error:" in line):
                        if "desktop.cjs:" in line:
                            print("desktop.cjs:" + line.rsplit("desktop.cjs:", 1)[1][:30])
                        elif "/" not in line and "\\" not in line and len(line) < 160:
                            print(line)
            raise
        assert seen == [(phase, key) for phase in ("seed", "receive") for key in CALLS]
        assert [e["applied"] for e in result["receive"]["events"]] == [True, True, False]
        for phase in ("seed", "receive"):
            assert result[phase]["hostExitObserved"]
            assert result[phase]["sidecarExitObserved"] == (True if arm == "candidate" else None)
        receipt = HERE / (f"smoke-{arm}-{uuid.uuid4().hex[:6]}.json")
        desktop.lab.put(receipt, {"arm": arm, "kind": "scripted-fixture-only", **result})
        print(json.dumps({"arm": arm, "receipt": receipt.name, "versions": [
            {"app": result[k]["appPid"], "host": result[k]["pid"], "version": result[k]["version"],
             "ms": result[k]["appSessionMs"]} for k in ("seed", "receive")],
            "results": [{k: e[k] for k in ("status", "lens", "applied", "callValidated")}
                        for e in result["receive"]["events"]]}), flush=True)
        return arm, root, receipt.name

    return exercise(stack.enter_context(tempfile.TemporaryDirectory(prefix="trial-", dir=HERE)))


if __name__ == "__main__":
    with ExitStack() as stack:
        runs = [smoke(arm, stack) for arm in sys.argv[1:] or ["candidate", "none", "candidate"]]
        for name in ("profile", "fixture"):
            assert len({desktop.identity(root / name) for _, root, _ in runs}) == len(runs)
        for arm, root, _ in runs:
            registry = list((root / "profile").rglob("registration-v1.json"))
            assert len(registry) == (1 if arm == "candidate" else 0)
        summary = {"distinctProfilesAndRoots": len(runs), "sameCaseIds": list(CALLS),
                   "registrationsIsolated": True, "runs": [filename for _, _, filename in runs]}
        desktop.lab.put(HERE / f"isolation-{uuid.uuid4().hex[:6]}.json", summary)
        print(json.dumps(summary), flush=True)
