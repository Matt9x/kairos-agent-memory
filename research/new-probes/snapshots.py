"""Verify and stage inert files from two registry releases. Do not extract TAR paths directly."""
import argparse
import base64
from collections import Counter
import concurrent.futures
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import sys
import tarfile
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parent))
from registry import DESIGN, LIMITS, PACKAGES, HERE, SUM, Reject, github, license_id, publish, read, require, request, screen


def verify_notice(kind, raw):
    body = " ".join(raw.decode("utf-8-sig", "strict").lower().split())
    if kind == "MIT":
        return all(s in body for s in ("permission is hereby granted", "free of charge", "without warranty", "copyright"))
    if kind == "ISC":
        return "permission to use, copy, modify" in body and "disclaims all warranties" in body
    if kind in {"BSD-2-Clause", "BSD-3-Clause"}:
        markers = ("redistribution and use in source and binary forms", "redistributions of source code",
                   "redistributions in binary form", "disclaimed", "liab")
        endorsement = "neither the name" in body or "may not be used to endorse" in body
        return all(s in body for s in markers) and endorsement == (kind == "BSD-3-Clause")
    return False


SKIP = set("node_modules dist dist-test build coverage tmp temp test tests __tests__ __mocks__ spec specs "
           "fixtures fixture examples example docs doc vendor vendors vendored benchmark benchmarks".split())


def safe_name(path):
    if not path or len(path) > 145 or path.startswith("/") or path.endswith("/"):
        return False
    for part in path.split("/"):
        if not re.fullmatch(r"[A-Za-z0-9@_-][A-Za-z0-9@_.-]*", part) or part.endswith("."):
            return False
        if re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\..*)?", part, re.I):
            return False
    return True


def is_source(path):
    if not safe_name(path) or any(p.lower() in SKIP for p in path.split("/")):
        return False
    return bool(re.search(r"\.[cm]?[jt]s$", path, re.I) and
                not re.search(r"(?:^|[._/-])(?:d|spec|test|min|minified|bundle\.min)\.[cm]?[jt]s$", path, re.I))


def inert_sources(path, raw):
    if len(raw) > LIMITS["sourceMax"]:
        return "source-too-large"
    if not raw.strip() or b"\0" in raw:
        return "empty-or-binary"
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return "invalid-utf8"
    if max(map(len, text.splitlines()), default=0) > LIMITS["lineMax"]:
        return "line-too-long"
    return None


def ordered_key(path):
    return SUM((DESIGN["seed"] + "\0" + path).encode())


def archive_members(archive):
    members = {}
    for index, info in enumerate(archive):
        require(index < LIMITS["memberMax"], "too-many-tar-members")
        if info.isdir():
            continue
        require(info.isfile() and not info.sparse, "nonregular-tar-member")
        require(info.name.startswith("package/") and "\\" not in info.name and "\0" not in info.name
                and not {".", "..", ""}.intersection(info.name.split("/")), "unsafe-tar-path")
        name = info.name[8:]
        require(name not in members, "duplicate-tar-member")
        require(0 <= info.size <= LIMITS["expandedMax"], "tar-member-too-large")
        members[name] = info
    return members


def unpack(package, version, raw, wanted):
    require(len(raw) <= LIMITS["compressedMax"], "compressed-too-large")
    actual = "sha512-" + base64.b64encode(hashlib.sha512(raw).digest()).decode()
    require(actual == version["integrity"], "sri-mismatch")
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as f:
        plain = f.read(LIMITS["expandedMax"] + 1)
    require(len(plain) <= LIMITS["expandedMax"], "expanded-too-large")
    with tarfile.open(fileobj=io.BytesIO(plain), mode="r:") as tar:
        members = archive_members(tar)

        def content(name):
            info = members[name]
            with tar.extractfile(info) as f:
                data = f.read()
            require(len(data) == info.size, "truncated-member")
            return data

        require("package.json" in members, "missing-package-metadata")
        meta_raw = content("package.json")
        meta = json.loads(meta_raw)
        require(meta.get("name") == package and meta.get("version") == version["version"], "package-identity")
        require(github(meta.get("repository")) == version["repository"], "package-repository")
        require(license_id(meta.get("license")) == version["license"], "package-license")
        if meta.get("gitHead"):
            require(meta["gitHead"].lower() == version["gitHead"], "package-githead")
        notices = sorted(p for p in members if re.fullmatch(r"(?:licen[cs]e|copying)(?:\.(?:md|txt|markdown))?", p, re.I))
        require(len(notices) == 1, "missing-or-ambiguous-license")
        notice = notices[0]
        notice_raw = content(notice)
        require(verify_notice(version["license"], notice_raw), "notice-markers")
        files = {}
        excluded = Counter()
        if wanted is None:
            candidates = sorted((p for p in members if is_source(p)), key=ordered_key)
            require(len(candidates) == len({p.lower() for p in candidates}), "case-clash")
        else:
            candidates = sorted(wanted)
            require(len(candidates) == len(set(candidates)) and all(is_source(p) for p in candidates), "invalid-old-selection")
        missing = {}
        for path in candidates:
            why = "absent-path" if path not in members else None
            if not why and members[path].size > LIMITS["sourceMax"]:
                why = "source-too-large"
            if not why:
                data = content(path)
                why = inert_sources(path, data)
            if why:
                excluded[why] += 1
                if wanted is not None:
                    missing[path] = why
            elif len(files) < LIMITS["fileLimit"]:
                files[path] = data
            else:
                excluded["file-cap"] += 1
        return ({
            "archiveSha256": SUM(raw), "packageJsonSha256": SUM(meta_raw), "license": version["license"],
            "notice": {"path": notice, "sha256": SUM(notice_raw)}, "candidatePaths": len(candidates),
            "screenedOut": dict(excluded), "missing": missing,
            "files": [{"path": p, "sha256": SUM(data)} for p, data in files.items()]
        }, {notice: notice_raw, **files})


def save_verified(base, name, data):
    require(safe_name(name), "nonportable-path")
    dest = base.joinpath(*name.split("/"))
    require(dest.resolve().is_relative_to(base.resolve()), "path-escape")
    dest.parent.mkdir(exist_ok=True, parents=True)
    if dest.exists():
        require(dest.read_bytes() == data, "different-cached-bytes")
        return
    with dest.open("xb") as out:
        out.write(data)


def snapshot(row, cache, stage, wanted):
    result = {"slot": row["slot"], "package": row["package"]}
    version = row[stage]
    try:
        raw = request(row["package"], version["version"])
        result["receivedSha256"] = SUM(raw)
        record, files = unpack(row["package"], version, raw, wanted)
        base = cache / stage / str(row["slot"])
        require(base.resolve().is_relative_to(cache.resolve()), "cache-escape")
        for path, data in files.items():
            save_verified(base, path, data)
        result.update(record)
    except Reject as exc:
        result["excluded"] = str(exc)
    except (tarfile.TarError, ValueError, EOFError, gzip.BadGzipFile, zlib.error, KeyError, TypeError, AttributeError):
        result["excluded"] = "archive-or-metadata-invalid"
    return result


def run(evidence, cache, split, stage):
    lock = read(evidence / "releases.json")
    require(len(lock["rows"]) == len(PACKAGES), "incomplete-release-lock")
    # Rediscover exclusions locally, including the historical owner set.
    rows = json.loads(json.dumps(lock["rows"]))
    for item in rows:
        if item.get("old") and item.get("next"):
            item.pop("excluded", None)
    require(screen(rows) == lock, "release-lock-mismatch")
    directory = evidence / split
    wanted = {}
    if stage == "next":
        for unit in read(directory / "blind.json")["units"]:
            wanted.setdefault(unit["slot"], set()).add(unit["path"])
    tasks = [row for row in rows if row["split"] == split and not row.get("excluded")]
    path = directory / (stage + ".json")
    prior = None
    if path.exists():
        prior = read(path)
        by_slot = {row["slot"]: row for row in prior["rows"]}
        require(list(by_slot) == [r["slot"] for r in tasks], "wrong-prior-archive-slots")

    def one(row):
        if prior and "excluded" in by_slot[row["slot"]]:
            return by_slot[row["slot"]]  # do not replace a frozen exclusion on replay
        selected = wanted.get(row["slot"], set()) if stage == "next" else None
        return snapshot(row, cache, stage, selected)

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(one, tasks))
    output = {"split": split, "stage": stage, "releaseLockSha256": SUM((evidence / "releases.json").read_bytes()), "rows": results}
    publish(path, output)
    print(split, stage, "snapshot", SUM(path.read_bytes()), dict(Counter(r.get("excluded", "verified") for r in results)))
    print("eligible files", sum(len(r.get("files", ())) for r in results))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("cache", type=Path)
    parser.add_argument("split", choices=("development", "holdout"))
    parser.add_argument("stage", choices=("old", "next"))
    args = parser.parse_args()
    run(args.evidence, args.cache, args.split, args.stage)
