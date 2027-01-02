"""Read public npm release metadata. No npm, Git, credentials, imports from upstream, or redirects."""
import argparse
import base64
import concurrent.futures
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import time
import urllib.error
import urllib.request

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1] if (HERE.parents[1] / "src/code-provenance").is_dir() else HERE.parent / "hold"
DESIGN = json.loads((HERE / "design.json").read_bytes())
LIMITS = DESIGN["screen"]
REGISTRY = "https://registry.npmjs.org"
assert DESIGN["registry"] == REGISTRY
PACKAGES = DESIGN["development"] + DESIGN["holdout"]
assert len(set(PACKAGES)) == len(PACKAGES)
SUM = lambda b: hashlib.sha256(b).hexdigest()
REPO = r"[a-z0-9][a-z0-9_.-]*/[a-z0-9_.-]+"
NAME = r"(?:@[a-z0-9][a-z0-9_.-]*/)?[a-z0-9][a-z0-9_.-]*"
VER = r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)"


def dump(data):
    return (json.dumps(data, indent=2, ensure_ascii=True, sort_keys=True) + "\n").encode()


def publish(file, data):
    b = dump(data)
    if file.exists():
        if file.read_bytes() != b:
            raise ValueError("Different prior output. Use a new empty working directory")
        return
    file.parent.mkdir(exist_ok=True, parents=True)
    with file.open("xb") as out:
        out.write(b)


def read(file):
    return json.loads(file.read_bytes())


class Reject(ValueError):
    pass


def require(ok, reason):
    if not ok:
        raise Reject(reason)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request(package, version=None):
    require(package in PACKAGES and re.fullmatch(NAME, package), "invalid-package-name")
    if version is not None:
        require(re.fullmatch(VER, version), "invalid-version")
        uri = REGISTRY + "/" + package + "/-/" + package.split("/")[-1] + "-" + version + ".tgz"
        limit = LIMITS["compressedMax"]
    else:
        uri = REGISTRY + "/" + package.replace("/", "%2f")
        limit = LIMITS["metadataMax"]
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    req = urllib.request.Request(uri, headers={"User-Agent": "Kairos-offline-release-audit/1"})
    for attempt in range(3):
        try:
            with opener.open(req, timeout=30) as resp:
                require(resp.status == 200 and resp.geturl() == uri, "http-unexpected-response")
                raw = resp.read(limit + 1)
                require(len(raw) <= limit, "response-too-large")
                return raw
        except urllib.error.HTTPError as exc:
            reason = "http-" + str(exc.code)
            if exc.code not in {408, 429, 500, 502, 503, 504}:
                raise Reject(reason) from None
        except (urllib.error.URLError, OSError, TimeoutError):
            reason = "transport-error"
        if attempt != 2:
            time.sleep(attempt + 1)
    raise Reject(reason)


def github(value):
    if isinstance(value, dict):
        value = value.get("url")
    if not isinstance(value, str):
        return None
    value = value.strip().lower().removesuffix("/").removesuffix(".git")
    value = re.sub(r"^(?:(?:git\+)?(?:https?|ssh|git)://(?:git@)?(?:www\.)?github\.com/|git@github\.com:|github:)", "", value)
    return value if re.fullmatch(REPO, value) else None


def license_id(value):
    if isinstance(value, dict):
        value = value.get("type")
    return value if isinstance(value, str) and value in DESIGN["licenses"] else None


def exclusions():
    files = [
        "examples/historical-replay.holdout.json", "examples/historical-replay.manifest.json",
        "research/utility/data/tasks.json", "research/utility/repairs/tasks.json",
        *["research/utility/data/selection/" + name + ".json" for name in ("a", "a-control", "b", "c", "c-control")]
    ]
    repos = {"matt9x/kairos-agent-memory"}
    hashes = {}
    for file in files:
        raw = (ROOT / file).read_bytes()
        hashes[file] = SUM(raw)
        doc = json.loads(raw)
        if file.endswith("/a.json"):
            values = [row["repo"] for row in doc["projects"]]
        elif file.endswith("/b.json"):
            values = [row[0] for row in doc]
        elif file.endswith("/c.json"):
            values = [row[0] for row in doc["rows"]]
        elif "control" in file:
            values = []  # positional supplements for A and C
        else:
            values = [row["repo"] for row in doc if "repo" in row]
        for repo in values:
            require(re.fullmatch(REPO, repo.lower()), "bad-exclusion")
            repos.add(repo.lower())
    return {"inputSha256": hashes, "repositories": sorted(repos), "owners": sorted({r.split("/")[0] for r in repos})}


def release(doc, cutoff):
    when = datetime.fromisoformat(cutoff)
    stable = [v for v in doc["versions"] if re.fullmatch(VER, v) and v in doc["time"]
              and datetime.fromisoformat(doc["time"][v]) < when]
    if not stable:
        return None
    version = max(stable, key=numeric)
    info = doc["versions"][version]
    repo = github(info.get("repository"))
    git_head = info.get("gitHead") or ""
    sri = info.get("dist", {}).get("integrity") or ""
    return {
        "version": version, "published": doc["time"][version], "repository": repo,
        "license": license_id(info.get("license")),
        "gitHead": git_head.lower() if re.fullmatch(r"[0-9a-fA-F]{40}", git_head) else None,
        "integrity": sri if re.fullmatch(r"sha512-[a-zA-Z0-9+/]{86}==", sri) else None,
    }


def numeric(version):
    return tuple(map(int, version.split(".")))


def metadata(package):
    result = {"package": package, "split": "development" if package in DESIGN["development"] else "holdout",
              "slot": PACKAGES.index(package)}
    try:
        doc = json.loads(request(package))
        require(doc["name"] == package, "name-mismatch")
        result["old"] = release(doc, DESIGN["oldBefore"])
        result["next"] = release(doc, DESIGN["nextBefore"])
    except Reject as exc:
        result["excluded"] = str(exc)
    except (ValueError, TypeError, AttributeError, KeyError):
        result["excluded"] = "metadata-unreadable"
    return result


def reason(row):
    if row.get("excluded"):
        return row["excluded"]
    a, b = row["old"], row["next"]
    if not a or not b:
        return "missing-stable-release"
    if numeric(a["version"]) >= numeric(b["version"]) or datetime.fromisoformat(a["published"]) >= datetime.fromisoformat(b["published"]):
        return "no-forward-pair"
    if not a["repository"] or a["repository"] != b["repository"]:
        return "unknown-or-changed-repository"
    if not a["gitHead"] or not b["gitHead"] or a["gitHead"] == b["gitHead"]:
        return "missing-or-identical-githead"
    if not a["license"] or not b["license"]:
        return "license-not-whitelisted"
    if not a["integrity"] or not b["integrity"]:
        return "integrity-unavailable"
    return None


def screen(rows):
    prior = exclusions()
    registered = set()
    for i, row in enumerate(rows):
        require(row["package"] == PACKAGES[i] and row["slot"] == i, "cohort-order")
        owners = {v["repository"].split("/")[0] for key in ("old", "next")
                  if (v := row.get(key)) and v["repository"]}
        exclusion = reason(row)
        if set(prior["owners"]) & owners:
            exclusion = "historical-owner"
        elif registered & owners:
            exclusion = "duplicate-owner"
        registered.update(owners)
        if exclusion:
            row["excluded"] = exclusion
    return {"schema": "kairos/m6-js-release-lock-v1", "designSha256": SUM((HERE / "design.json").read_bytes()),
            "exclusions": prior, "rows": rows}


def collect(dst):
    from collections import Counter
    ready = dst / "releases.json"
    require(not ready.exists(), "release-lock-exists")
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        rows = list(pool.map(metadata, PACKAGES))
    lock = screen(rows)
    publish(ready, lock)
    print("release lock", SUM(ready.read_bytes()))
    for split in ("development", "holdout"):
        print(split, dict(Counter(r.get("excluded", "eligible") for r in rows if r["split"] == split)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    collect(parser.parse_args().destination)
