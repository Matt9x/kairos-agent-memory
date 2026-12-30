"""Offline M4 integration test. Reads only the prior 34-case IDE fixture pack."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import m4


def init(root, key, raw):
    repo = root / "repo"
    target = repo / key / "policy.py"
    target.parent.mkdir(parents=True)
    target.write_bytes(raw)
    git = shutil.which("git")
    env = m4._environment(root, git)
    # Only the new test project is ever initialized. No remote or user Git config.
    for args in (["init", "-q"], ["-c", "core.autocrlf=false", "add", "--", key + "/policy.py"],
                 ["-c", "user.email=m4@example.invalid", "-c", "user.name=Fixture",
                  "-c", "commit.gpgSign=false", "commit", "-qm", "local fixture"]):
        subprocess.run([git, *args], env=env, cwd=repo, check=True, timeout=15,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return repo, target


def check(row, example):
    if row["status"] == "hit":
        assert row["example"] == example
    else:
        assert row["example"] is None
    assert row["elapsedMs"] >= 0
    if row["status"] in ("hit", "miss", "blocked"):
        assert row["stages"]["syncMs"] is not None
    if row["status"] in ("stored", "hit", "miss", "blocked", "anchor_unavailable"):
        assert all(row["stages"][name] is not None for name in ("startupMs", "toolMs", "exitMs"))
    return {k: v for k, v in row.items() if k != "example"}


def pair(args, case):
    key = case["id"]
    source = args.tasks / key
    old = json.loads((source / "s1.json").read_bytes())
    symbol = old["sourceId"].split("#")[1]
    assert old["key"] == key and case["symbol"] == symbol
    with TemporaryDirectory(dir=HERE, prefix="m4-pair-") as tmp:
        root = Path(tmp)
        repo, target = init(root, key, (source / "s1/policy.py").read_bytes())
        db = root / "state" / "task.db"
        params = repo, db, args.server, key, symbol
        control = repo, root / "state/control.db", args.server, key, symbol
        initial = check(m4.remember(*control, old["example"]), old["example"])
        same = check(m4.recall(*control), old["example"])
        # No intervening recall or sync in the paired arm.
        first = check(m4.remember(*params, old["example"]), old["example"])
        new = source / "s2" / "policy.py"
        if new.is_file():
            target.write_bytes(new.read_bytes())
        else:
            assert target.resolve().is_relative_to(root.resolve())
            target.unlink()
        second = check(m4.recall(*params), old["example"])
        # Keep both recalls even on an unresolvable initial anchor.
        return {"case": key, "category": case["category"], "controlWrite": initial,
                "unchanged": same, "s1": first, "s2": second}


def controls(server):
    key = "k0000000001"
    raw = b"def quota(values, limit):\n    return sum(values[:limit])\n"
    example = "api(values, limit=take)"
    with TemporaryDirectory(dir=HERE, prefix="m4-controls-") as tmp:
        root = Path(tmp)
        repo, target = init(root, key, raw)
        other, _ = init(root / "other", key, raw)
        db = root / "control.sqlite"
        params = repo, db, server, key, "quota"
        results = {}

        def expect(name, row, expected, text=None):
            results[name] = check(row, text)
            assert row["status"] == expected, (name, row["status"], row["reason"])

        expect("stored", m4.remember(*params, example), "stored")
        expect("duplicate", m4.remember(*params, example), "write_failed")
        expect("hit", m4.recall(*params), "hit", example)
        expect("wrong_key", m4.recall(repo, db, server, "k0000000002", "quota"), "miss")
        expect("wrong_symbol", m4.recall(repo, db, server, key, "other"), "unknown")
        expect("wrong_repo", m4.recall(other, db, server, key, "quota"), "miss")
        copied = root / "copied.sqlite"
        shutil.copyfile(db, copied)
        expect("copied_db", m4.recall(repo, copied, server, key, "quota"), "miss")
        expect("missing_db", m4.recall(repo, root / "missing.db", server, key, "quota"), "unknown")
        expect("db_inside_repo", m4.remember(repo, repo / "bad.db", server, key, "quota", example), "unknown")
        expect("bad_key", m4.recall(repo, db, server, "../policy", "quota"), "unknown")
        expect("missing_anchor", m4.remember(repo, root / "bad.db", server, key, "absent", example),
               "anchor_unavailable")
        (root / "unreadable.db").write_bytes(b"This is not a database")
        expect("broken_db", m4.recall(repo, root / "unreadable.db", server, key, "quota"), "unknown")
        (root / "not-git/.git").mkdir(parents=True)
        expect("bad_git", m4.recall(root / "not-git", db, server, key, "quota"), "unknown")
        assert results["bad_git"]["reason"] == "git_project_invalid"
        expect("invalid_example", m4.remember(repo, root / "expr.db", server, key, "quota", "api(fn())"),
               "write_failed")
        with patch.object(m4, "TIMEOUT", 0.001):
            expect("deadline", m4.recall(*params), "unknown")
        assert results["deadline"]["reason"] == "timeout"
        expect("after_deadline", m4.recall(*params), "hit", example)
        target.write_bytes(raw + b"\ndef theme():\n    return 3\n")
        expect("unrelated_edit", m4.recall(*params), "hit", example)
        target.write_bytes(raw.replace(b"sum(", b"max("))
        expect("bound_edit", m4.recall(*params), "blocked")
        target.write_bytes(raw)
        expect("rollback", m4.recall(*params), "hit", example)
        # A wrong original statement is a negative control. It must not be repaired or hidden.
        wrong = "api(values, obsolete=take)"
        wrong_params = (repo, root / "wrong.db", server, key, "quota")
        expect("incorrect_original_write", m4.remember(*wrong_params, wrong), "stored")
        expect("incorrect_original_recall", m4.recall(*wrong_params), "hit", wrong)
        return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for name in ("tasks", "manifest", "server", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    manifest = args.manifest.read_bytes().replace(b"\r\n", b"\n")
    assert hashlib.sha256(manifest).hexdigest() == "f97947959b779f498f42215365e3bba776f1aa4a1a44122e3891a94f88146853"
    cases = json.loads(manifest)["cases"]
    assert len(cases) == len({c["id"] for c in cases}) == 34
    assert not args.output.exists()
    with ThreadPoolExecutor(max_workers=4) as pool:
        records = list(pool.map(lambda case: pair(args, case), cases))
    summary = {name: dict(Counter(row[name]["status"] for row in records))
               for name in ("controlWrite", "unchanged", "s1", "s2")}
    print(json.dumps(summary), flush=True)
    guard = controls(args.server)
    with args.output.open("x", encoding="utf-8") as file:
        json.dump({"kind": "prior-ide-inputs-only", "baseCommit": m4.BASE_COMMIT,
                   "adapterSha256": hashlib.sha256(Path(m4.__file__).read_bytes()).hexdigest(),
                   "replaySha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                   "distSha256": m4.DIST_SHA256, "summary": summary, "rows": records, "checks": guard},
                  file, indent=2)
        file.write("\n")
    print(json.dumps({"checks": len(guard)}))
    assert summary == {"s1": {"stored": 34}, "controlWrite": {"stored": 34}, "unchanged": {"hit": 34},
                       "s2": {"blocked": 31, "hit": 3}}
