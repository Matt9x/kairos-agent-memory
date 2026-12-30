"""Use the previous public registry reader with a separate immutable sampling plan."""
import argparse
from collections import Counter
import copy
import importlib.util
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
PREVIOUS = HERE.parent / "new-probes"
ROOT = HERE.parents[1] if (HERE.parents[1] / "src/code-provenance").is_dir() else HERE.parent / "hold"
INDEPENDENT = ROOT / "research" / "independent" / "source-plan.json"
EVIDENCE = HERE / "evidence"
CACHE = HERE / "cache"


def load_module(name):
    spec = importlib.util.spec_from_file_location(name, PREVIOUS / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


r = load_module("registry")
PINS = {
    HERE / "design.json": "dc6483a11b743e8120427a3500def97bc218cb3719e16905f700ca65a08e3fbe",
    HERE / "PROTOCOL.zh-CN.md": "3a4ea9f6da152020d6e31cab676bbc75851d3d1c13636ea8a51815c675197702",
    PREVIOUS / "design.json": "165656c7c5d2e377206e7ea1867159c5d5756bd539624747e6350be6ffb7f271",
    PREVIOUS / "evidence/releases.json": "e7dfe25bcbde4acdde44d54a55554bc8ecd4c1b25866c4c0c49bfd885eb26055",
    INDEPENDENT: "0309293fbc34e47dd0b17fafec3ca4394478c31e3467b7a703420f09ee8830e6",
}
for f, expected in PINS.items():
    r.require(r.SUM(f.read_bytes()) == expected, "preregistration-or-exclusion-input-changed")
previous_plan = r.read(PREVIOUS / "design.json")
previous_lock = r.read(PREVIOUS / "evidence/releases.json")
independent = r.read(INDEPENDENT)
design = r.read(HERE / "design.json")
r.require([row["package"] for row in previous_lock["rows"]] ==
          previous_plan["development"] + previous_plan["holdout"], "prior-slot-order")
r.require(len(previous_lock["rows"]) == 111 and len(independent["candidates"]) == 108, "prior-roster")
blocked_packages = set(previous_plan["development"] + previous_plan["holdout"])
blocked_packages.update(row["distribution"].lower() for row in independent["candidates"])
packages = design["holdout"]
r.require(len(packages) == len(set(packages)) == 303 and not blocked_packages.intersection(packages),
          "repeated-package")
r.require(all(re.fullmatch(r.NAME, package) for package in packages), "bad-name")
r.require(design["registry"] == r.REGISTRY and not design["development"], "registration")


def exclusions():
    prior = previous_lock["exclusions"]
    repos = set(prior["repositories"]) | set(independent["excluded"]["repositories"])
    repos.update(row["repo"].lower() for row in independent["candidates"])
    for row in previous_lock["rows"]:
        for key in ("old", "next"):
            release = row.get(key) or {}
            if release.get("repository"):
                repos.add(release["repository"].lower())
    owners = {repo.split("/")[0] for repo in repos} | set(design["extraBlockedOwners"])
    owners |= set(prior["owners"]) | set(independent["excluded"]["owners"])
    r.require("matt9x" in owners and len(owners) == 268, "prior-owner-count")
    return {"repositories": sorted(repos), "owners": sorted(owners),
            "blockedPackages": sorted(blocked_packages),
            "pinnedInputs": {"independent/source-plan.json" if f == INDEPENDENT
                             else f.relative_to(HERE.parent).as_posix(): h for f, h in PINS.items()}}


# Isolated instances in this process. Never edit, import or execute any staged package.
r.HERE, r.ROOT, r.DESIGN, r.LIMITS, r.PACKAGES = HERE, ROOT, design, design["screen"], packages
r.exclusions = exclusions
s = load_module("snapshots")

# Before any downloads, exclude security/authentication, cryptographic and sensitive material.
SKIP_PATH = re.compile(
    r"(?i)(?:^|[/._-])(?:auth\w*|security|crypt\w*|jwt|secret\w*|credentials?|password\w*|passwd|"
    r"cookie\w*|session\w*|signing|hmac|digest\w*|ssh|tls|ssl|certificates?|hash\w*|keys?|"
    r"aes|rsa|sha\d*|md5|decrypt\w*|encrypt\w*|exploit\w*|attack\w*|malware|payload\w*)(?:[/._-]|$)"
)
SKIP_CONTENT = re.compile(
    rb"(?i)\b(?:crypto|cryptography|bcrypt|scrypt|sha(?:1|224|256|384|512)|hmac|md5|aes|rsa|ecdh|ecdsa|"
    rb"createhash|createcipher\w*|private[_-]?key|secret[_-]?key|access[_-]?token|api[_-]?key|"
    rb"password|passwd|credential\w*|oauth\w*|authorization|jsonwebtoken|exploit|malware)\b"
)


def permitted_path(name, original=s.is_source):
    return original(name) and not SKIP_PATH.search(name)


def permitted_text(name, raw, original=s.inert_sources):
    return original(name, raw) or ("sensitive-or-unsupported-topic" if SKIP_CONTENT.search(raw) else None)


s.is_source = permitted_path
s.inert_sources = permitted_text


def verify_releases():
    lock = r.read(EVIDENCE / "releases.json")
    rows = copy.deepcopy(lock["rows"])
    r.require(len(rows) == len(packages), "incomplete-release-lock")
    for item in rows:
        if item.get("old") and item.get("next"):
            item.pop("excluded", None)
    r.require(r.screen(rows) == lock, "changed-lock")
    owners = [row["old"]["repository"].split("/")[0] for row in rows if not row.get("excluded")]
    r.require(not set(owners).intersection(exclusions()["owners"]) and
              len(set(owners)) == len(owners), "owner-overlap")
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=("inspect", "metadata", "old", "next", "verify"))
    action = parser.parse_args().stage
    if action == "inspect":
        print("packages", len(packages), "owners excluded", len(exclusions()["owners"]))
        return
    if action == "metadata":
        # Avoid freezing an entirely blocked environment as 303 missing owners.
        r.require(not (EVIDENCE / "releases.json").exists(), "release-lock-exists")
        r.require(json.loads(r.request(packages[0]))["name"] == packages[0], "registry unavailable")
        r.collect(EVIDENCE)
    rows = verify_releases()
    counts = Counter(row.get("excluded", "paired") for row in rows)
    print("metadata", dict(counts))
    if action == "next":
        folder = EVIDENCE / "holdout"
        plan = r.read(folder / "plans.json")
        r.require(plan["blindHash"] == r.SUM((folder / "blind.json").read_bytes())
                  and plan["oldHash"] == r.SUM((folder / "old.json").read_bytes())
                  and plan["releaseHash"] == r.SUM((EVIDENCE / "releases.json").read_bytes()),
                  "old-plans-not-frozen")
    if action in ("old", "next"):
        (CACHE / action).mkdir(exist_ok=True, parents=True)
        s.run(EVIDENCE, CACHE, "holdout", action)


if __name__ == "__main__":
    main()
