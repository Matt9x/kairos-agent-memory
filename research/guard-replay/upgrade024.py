"""Stage only the pinned 0.2.4 explicit-auto replay drivers. This does not run an editor."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys
from zipfile import ZipFile

BASE = "3692aaed7418adefb3458297790cc2054d3e5ef2ab24f4dda410a1115f222408"
VSIX = "151580f80cc487e6296571f971203f560c4063c5698a22c0bb44a562db1f1b5e"
ACTIONS = "d3ad611fbc2b289e32b7bf93e941671606d8565d8be5eb99386b96183b010673"
PINS = {
    "guard-replay/PLAN.zh-CN.md": "a20733dca76466cff5c7a2f6fb9190a4d9094c98bc8433784b76e2641790fc0f",
    "guard-replay/actions.py": "d462cbf715e05493a55cf4b85a08a5b809cd7ebd5f8e301c4824700f6a8a6c3b",
    "guard-replay/replay.py": "97807f82456e53e98fab0bc05e378300d016a570a0ce462137001857653e2f8e",
    "guard-replay/report.py": "a8658afb5bfa4ab52890395ebbd34aec32b942e7311d0bc8f73a5e16120a14c2",
    "guard-replay/test_replay.py": "6d3291333f4e201950e1afbfc828770ce25e1ea2481e034fdac614ae63965fde",
    "replication/rep_desktop.py": "48a73ba6a8ff81a8e57509945a33b6f3ec127633ec2589311fd234ad254eb907",
    "replication/guarded.cjs": "91a638c017899e557e2397fd8e51458c5d52766963ca195b21b67ef093483b65",
    "independent/order.json": "bf675272244723c7b2fcb4cfbab457efa7afc5195d6754fca7ff6345843e200a",
    "independent/desktop.py": "13a11e79f1fb67443a02fe7aff817de7bf64d24b5256e22e7c2b91169fb89b04",
    "ide/vscode_lab.py": "dcd950e5cd43327b2b6c494f6811b6d828540bd45365d709f2c6866a3013f053",
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(b):
    return sha256(b).hexdigest()


def read(root, rel):
    path = root / rel
    require(path.resolve(strict=True) == path and path.is_relative_to(root) and path.is_file(), "linked input")
    return path.read_bytes()


def verify_pack(pack):
    blob = read(pack, "kairos-call-memory.vsix")
    require(digest(blob) == VSIX, "unexpected VSIX digest")
    with ZipFile(BytesIO(blob)) as archive:
        members = [p for p in archive.namelist() if p.startswith("extension/") and not p.endswith("/")]
        files = [p.relative_to(pack).as_posix() for p in (pack / "extension").rglob("*") if p.is_file()]
        require(sorted(members) == sorted(files), "staged files differ")
        require(all(read(pack, p) == archive.read(p) for p in members), "staged content differs")
    require(json.loads(read(pack, "extension/package.json"))["version"] == "0.2.4", "version mismatch")


def build(source):
    data = {name: read(source / "research", name) for name in PINS}
    require({k: digest(v) for k, v in data.items()} == PINS, "original driver changed")

    def edit(name, old, new):
        before = old.encode()
        require(data[name].count(before) == 1, "unexpected patch context " + name)
        data[name] = data[name].replace(before, new.encode(), 1)

    replay, report = "guard-replay/replay.py", "guard-replay/report.py"
    actions, driver = "guard-replay/actions.py", "replication/guarded.cjs"
    plan = "guard-replay/PLAN.zh-CN.md"
    for name in (plan, replay, report, actions, driver, "guard-replay/test_replay.py"):
        edit(name, "0.2.3", "0.2.4")
    edit(plan, "0.2.4 VSIX", "0.2.4 VSIX，显式选择 auto 作为追加回归")
    edit(driver, "api.guardedContext(id,entry.variables)", "api.guardedContext(id,entry.variables,'auto')")
    # The 0.2.4 production service permits independent current-source authorization only here.
    edit(driver, "observation.currentOnly=await api.test.authorizeCurrent(",
         "assert.ok(['AMBIGUOUS_SYMBOL','SYMBOL_NOT_FOUND','UNSUPPORTED_SYMBOL','EXAMPLE_NOT_BINDABLE']"
         ".includes(error.message),'unsupported independent authorization');\n"
         "            observation.currentOnly=await api.test.authorizeCurrent(")
    edit("replication/rep_desktop.py", BASE, VSIX)
    edit(actions, BASE, VSIX)
    for name in (driver, "replication/rep_desktop.py"):
        edit(actions, PINS[name], digest(data[name]))
    for name in (replay, report):
        edit(name, "guarded-history/1", "guarded-history/1-explicit-auto-024")
    edit(report, "post-hoc fixed expression replay;", "0.2.4 explicit auto, post-hoc fixed expression replay;")
    edit(replay, "    seal=lock(plan)",
         f"    need(digest(encode(plan))=='{ACTIONS}','original 76-action allocation changed')\n"
         "    seal=lock(plan)")
    edit(replay, "        from report import verify",
         f"        safe(args.public,'actions.json','{ACTIONS}')\n        from report import verify")
    edit(replay, "    work=args.work.absolute()",
         "    work=args.work.absolute()\n"
         "    need(work==a.ROOT.parent.parent/'run','use the isolated scratch/run directory')")
    return data


def stage(source, scratch, pack):
    require(sys.flags.isolated and sys.dont_write_bytecode and sys.flags.no_site and __debug__, "use -I -B -S")
    require(not scratch.exists() and not scratch.is_symlink() and scratch.absolute() == scratch.resolve()
            and scratch.parent.is_dir(), "scratch must be a new real directory under an existing parent")
    scratch = scratch.absolute()
    source = source.resolve(strict=True)
    require(not scratch.is_relative_to(source), "keep staging outside the original project")
    if pack:
        pack = pack.resolve(strict=True)
        require(not scratch.is_relative_to(pack), "keep staging outside the installed package")
        verify_pack(pack)
    files = build(source)
    scratch.mkdir()
    root = scratch / "driver/research"
    for name, raw in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as f:
            f.write(raw)
        require(read(root, name) == raw, "driver write mismatch")
    print("Staged 0.2.4 explicit auto. Historical allocation SHA-256", ACTIONS)
    print("VSIX verified." if pack else "No package checked. Public records verification only.")
    print("No editor run or outcome verified.")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source-root", type=Path, required=True)
    p.add_argument("--scratch", type=Path, required=True)
    group = p.add_mutually_exclusive_group(required=True)
    group.add_argument("--pack", type=Path)
    group.add_argument("--public-only", action="store_true")
    args = p.parse_args()
    stage(args.source_root, args.scratch, args.pack)
