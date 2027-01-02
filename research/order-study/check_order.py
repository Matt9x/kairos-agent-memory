"""Validate the six existing two-release contracts and the new 2x2 wording in memory.

This script reads only three pinned JSON inputs. It never imports a release or
builds or executes a participant expression. The output contains counts only.
"""
from __future__ import annotations

from hashlib import sha256
from inspect import Parameter, Signature
from itertools import product
from pathlib import Path
import argparse
import json
import re

HERE = Path(__file__).resolve().parent
PINS = {
    "roster.json": "d20f702230fd54ec4a2c05dd048f5f81744f1d2e76be8ffcb8351fe865d35d34",
    "wording.json": "084a05dfc7dbe2ce88252c25212cfcd31e3f43273ac69ef55ae43fcc71aa200b",
    "order-prompts.json": "3d4e341d52018c4beb6285c6025f2728650ea95dcc56536342a9bc6e03017c60",
}
REPEAT = {4, 13, 25, 49}
MIGRATIONS = {5: 0, 101: 2}
CONDITIONS = ("aligned", "shifted")
INTRO = "Apply all of the following requirements."
WORDS = re.compile(r"[A-Za-z_]\w*")
CUES = {"api", "first", "second", "third", "previous", "migration", "migrate",
        "aligned", "shifted", "positional", "keyword", "signature", "parameter", "argument"}


def check(value, message):
    if not value:
        raise ValueError(message)


def pinned(path):
    raw = path.read_bytes().replace(b"\r\n", b"\n")
    check(sha256(raw).hexdigest() == PINS[path.name], "input_digest_changed")
    return json.loads(raw)


def assemble(item, narrative, listing):
    """Only these two fields replace the corresponding current-session fields."""
    check(narrative in CONDITIONS and listing in CONDITIONS, "unknown_condition")
    request = " ".join([item["intro"], *(item["clauses"][name] for name in item[narrative])])
    return {"request": request, "variables": list(item[listing])}


def contract(params, count):
    check(len(params) == count and all(kind == "both" and required is True
                                       for _, kind, required in params), "unexpected_parameter")
    return Signature([Parameter(name, Parameter.POSITIONAL_OR_KEYWORD) for name, _, _ in params])


def explicit(form, mapping):
    positional, named = form
    check(sorted(positional + named) == sorted(mapping), "invalid_form")
    return [mapping[n] for n in positional], {n: mapping[n] for n in named}


def audit_item(slot, wording, item):
    pid = slot["parent"]
    check(set(item) == {"parent", "intro", "clauses", "aligned", "shifted"} and
          item["parent"] == pid == wording["parent"], "identity")
    check(pid in REPEAT or pid in MIGRATIONS, "unselected")
    before, roles = wording["prior"], wording["roles"]
    old = contract(slot["oldParams"], 3 if pid in REPEAT else 2)
    new = contract(slot["newParams"], 3)
    check(len(set(roles.values())) == len(roles) == 3, "wrong_names")
    old_args, old_kw = explicit(slot["oldForm"], before)
    check(old.bind(*old_args, **old_kw).arguments == before, "old_positive_control")
    args, kw = explicit(slot["newForm"], roles)
    check(new.bind(*args, **kw).arguments == roles, "new_positive_control")
    try:
        retained = new.bind(*old_args, **old_kw).arguments
    except TypeError:
        retained = None
    if pid in REPEAT:
        check(slot["category"] == "repeat" and not slot["roleChange"] and retained == before == roles
              and old == new, "historical_call_should_bind")
    else:
        names = list(new.parameters)
        added = names.pop(MIGRATIONS[pid])
        check(slot["category"] == "migration" and slot["roleChange"] and retained is None
              and names == list(old.parameters) and added not in before
              and {k: roles[k] for k in names} == before, "historical_call_should_fail")
    correct = [roles[k] for k in new.parameters]
    shifted = correct[1:] + correct[:1]
    check(item["aligned"] == correct and item["shifted"] == shifted and
          all(x != y for x, y in zip(correct, shifted)), "wrong_permutation")
    check(new.bind(*correct).arguments == roles and new.bind(*shifted).arguments != roles,
          "positional_shortcut_not_distinguishable")
    clauses = item["clauses"]
    check(set(clauses) == set(correct) and item["intro"] == INTRO, "clause_names")
    reserved = {x.casefold() for x in set(old.parameters) | set(new.parameters)} | CUES
    for name, text in clauses.items():
        check(isinstance(text, str) and re.fullmatch(r"[A-Z][A-Za-z_, ]+\.", text), "sentence")
        check([w for w in WORDS.findall(text) if w in correct] == [name], "variable_mentions")
    variants = set()
    for narrative, listing in product(CONDITIONS, repeat=2):
        prompt = assemble(item, narrative, listing)
        words = WORDS.findall(prompt["request"])
        check([w for w in words if w in correct] == item[narrative] and prompt["variables"] == item[listing],
              "factor_coupling")
        check(not reserved.intersection(w.casefold() for w in words), "forbidden_cue")
        check(set(prompt) == {"request", "variables"}, "unexpected_output")
        variants.add((prompt["request"], tuple(prompt["variables"])))
    check(len(variants) == 4, "missing_cell")


def negative_controls(slot, wording, item):
    a, b, _ = item["aligned"]
    changed = dict(item["clauses"])
    for bad in (
        dict(item, shifted=item["aligned"]),
        dict(item, clauses={**changed, a: "Use " + a + " and " + b + "."}),
        dict(item, clauses={**changed, a: "Use " + a + " as " + next(iter(wording["roles"])).upper() + "."}),
        dict(item, clauses={**changed, b: "Use " + b + " first."}),
        dict(item, intro=INTRO + " " + b),
        dict(item, hidden="test"),
    ):
        try:
            audit_item(slot, wording, bad)
        except ValueError:
            continue
        raise ValueError("bad_variant_accepted")


def audit(study):
    slots = pinned(study / "roster.json")["selected"]
    labels = pinned(study / "wording.json")
    prompts = pinned(HERE / "order-prompts.json")
    selected = REPEAT | set(MIGRATIONS)
    tasks = [(s, w) for s, w in zip(slots, labels, strict=True) if s["parent"] in selected]
    check(len(tasks) == 6 and {s["parent"] for s, _ in tasks} == selected and
          set(prompts) == {s["id"] for s, _ in tasks}, "wrong_population")
    for s, w in tasks:
        audit_item(s, w, prompts[s["id"]])
        negative_controls(s, w, prompts[s["id"]])
    print("OK: 6 contracts, 4 retained / 2 unbound old calls, 24 prompt cells, 36 negative controls.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--study", type=Path, default=HERE.parent / "replication")
    audit(parser.parse_args().study)
