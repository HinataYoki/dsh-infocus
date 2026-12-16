"""Reconcile the natural AB/BA runs and the separate fixed-program AC/CA probes.

Export requires the local DSH trial archives and Desktop replay summaries under dist/.
Use --check-csv docs to verify the published arithmetic without these archives.
Does not use a model or export prompts, source files, tool arguments or answers.
"""
import argparse
from pathlib import Path

from benchmark_pair import ROOT, collect, read, totals
from token_audit import read_csv, require, write_csv


NATURAL = {"gate-repair-loop": "ops", "fill": "long"}
CONTROL = {"short-titles": "probe", "counted-log": "probe"}
REPLAY = {"short-titles", "counted-log", "doubleCount", "numbered", "plain", "basename",
          "direct", "batch", "changed", "selected", "sameName", "log2", "log4"}
BUILDS = {"A": "A2", "B": "B2", "C": "C", "C+": "Cplus"}


def replay(folder):
    rows = []
    for arm, basename in BUILDS.items():
        for r in read(folder / f"{basename}-replay.json"):
            rows.append(dict(arm=arm, **r))
    index = {(r["arm"], r["name"]): r for r in rows}
    require(len(rows) == len(index) and set(index) == {(arm, name) for arm in BUILDS for name in REPLAY}, folder)
    for case in REPLAY:
        a, b, c = [index[arm, case] for arm in "ABC"]
        for arm in BUILDS:
            r = index[arm, case]
            r["matchesC"] = r["hash"] == c["hash"]
        # The direct inspection contains a different temporary workspace path.
        patched = index["C+", case]
        require(patched["bytes"] == c["bytes"] and (case == "direct" or patched["matchesC"]), case)
        if case in ("selected", "sameName", "changed"):
            require(a["hash"] == b["hash"] == c["hash"] and not c["clips"], case)
        if case in ("short-titles", "basename", "batch", "plain", "numbered", "sameName"):
            for r in (a, b, c):
                require(r["titles"] == r["contracts"] == r["entries"] == 12, case)
        if case in ("log4", "counted-log", "doubleCount"):
            require(all(r["warnings"] == 7 and r["notices"] == 1 for r in (a, b, c)), case)
        if case == "log2":
            require(all(r["warnings"] == 5 and r["outlier"] for r in (a, b, c)), case)
    return index


def reads(path, part, seen):
    counts = dict(reads=0, rereads=0, ranges=0, searches=0, shells=0)
    for event in read(path / (part + "-dispatch.json")):
        name = event["name"]
        if name in ("grep", "grep_context"):
            counts["searches"] += 1
        if name in ("pwsh", "bash"):
            counts["shells"] += 1
        if name not in ("read", "read_files") or event["error"]:
            continue
        args = event["readArgs"]
        paths = [args["file_path"]] if name == "read" else list(dict.fromkeys(args["paths"]))
        for value in paths:
            key = value.replace("\\", "/").removeprefix("./")
            counts["reads"] += 1
            counts["rereads"] += int(key in seen)
            counts["ranges"] += int("offset" in args or "limit" in args)
            seen.add(key)
    return counts


def trial(root, controlled, replays):
    groups = CONTROL if controlled else NATURAL
    arms = ("A", "C" if controlled else "B")
    scores, turns, calls = collect(root, arms=arms)
    expected = {(name, repeat, arm) for name in groups for repeat in (1, 2) for arm in arms}
    require(len(scores) == len(expected) and {(s["task"], s["repeat"], s["arm"]) for s in scores} == expected, root)
    for name in groups:
        for arm in arms:
            require(sorted(s["order"] for s in scores if s["task"] == name and s["arm"] == arm) == [1, 2], name)
    ref = read(root / "reference.json")
    templates, responses = {}, {}
    end = ""
    for s in scores:
        task, repeat, arm = s["task"], s["repeat"], s["arm"]
        folder = "focus" if task == "fill" else task + "--focus"
        path = root / f"main/r{repeat}/ds" / arm / groups[task] / folder
        summary = read(path / "summary.json")
        net = read(path / "requests.json")
        require(summary["started"] >= end, path)
        end = summary["ended"]
        require(all({k: req[k] for k in ref["wire"]} == ref["wire"] for req in net), path)
        prompts = {r["name"]: [r["fixture"], r["questionHash"]] for r in summary["rows"]}
        require(templates.setdefault(task, prompts) == prompts, path)
        if not controlled:
            require(prompts == ref[task], path)
        s["singleConstantEdits"] = None
        if task == "gate-repair-loop":
            checks = read(path / "checks.json")
            edits = read(path / "edits.json")
            require(len(edits) == len({e["file"] for e in edits}) == 12, path)
            s["singleConstantEdits"] = sum(e["changed"] == 1 and e["onlyConstant"] for e in edits)
            require(checks["passed"] == bool(s["passed"]), path)
            if s["passed"]:
                require(checks["layout"] and checks["unchanged"] and len(checks["checks"]) == 3
                        and all(c["passed"] for c in checks["checks"]), path)
                hashes = {e["file"]: e["hash"] for e in edits}
                require(s["singleConstantEdits"] == 12 and responses.setdefault(task, hashes) == hashes, path)
        if task == "fill":
            recall = summary["rows"][-1]
            require(not recall["passed"] or recall["actions"] == [[]], path)
        if controlled:
            row = summary["rows"][0]
            require(row["passed"] == all(row[k] for k in ("facts", "sameCode", "sameActions", "stable", "exact")), path)
            if row["sameCode"] and row["sameActions"]:
                require(len(net) == 2 and net[1]["appendedToolBytes"] == replays[arm, task]["bytes"], path)
                require(responses.setdefault((arm, task), net[1]["addedToolHash"]) == net[1]["addedToolHash"], path)

        def same(r):
            return (r["task"], r["repeat"], r["arm"]) == (task, repeat, arm)

        local_turns = list(filter(same, turns))
        local_calls = list(filter(same, calls))
        seen = set()
        for t in local_turns:
            t.update(reads(path, t["part"], seen))
        for k in ("reads", "rereads", "ranges", "searches", "shells", "errors", "innerErrors"):
            s[k] = sum(t[k] for t in local_turns)
        previous = None
        for req, c in zip(net, local_calls, strict=True):
            # Diagnostic residual only. Also includes serialization overhead
            # and, across turn boundaries, the next user message.
            c["growthExcludingPreviousOutput"] = c["inputDelta"] - previous["output"] if previous else None
            previous = c
            for field in ("relative", "relativeClipped", "contracts", "entries", "warns", "notices", "failedProbe", "finalValue"):
                c[field] = int(req[field])
        for r in [s, *local_turns, *local_calls]:
            r["suite"] = "controlled" if controlled else "natural"
        for k in ("relative", "relativeClipped", "failedProbe", "finalValue", "spill"):
            s[k] = sum(c[k] for c in local_calls)
    return scores, turns, calls


def verify_csv(folder):
    """Check the joins and usage identities, independently of the private run logs."""
    def load(suffix):
        return read_csv(folder / ("benchmark-go-reverse" + suffix + ".csv"))

    def key(r):
        return r["suite"], r["task"], r["repeat"], r["arm"]

    def check_fields(row, parts, fields):
        for field in fields:
            require(int(row[field]) == sum(int(p[field]) for p in parts), (key(row), field))

    def check_sums(row, parts):
        check_fields(row, parts, ("input", "cached", "uncached", "cacheWrite", "output", "reasoning", "total"))
        require(int(row["requests"]) == len(parts), key(row))
        require(float(row["hitPct"]) == round(100 * int(row["cached"]) / int(row["input"]), 2), key(row))

    scores, turns, calls, previews = map(load, ["", "-turns", "-requests", "-replay"])
    suites = {"natural": (NATURAL, "AB"), "controlled": (CONTROL, "AC")}
    expected = {(suite, task, repeat, arm) for suite, (tasks, arms) in suites.items()
                for task in tasks for repeat in ("1", "2") for arm in arms}
    require(len(scores) == len(expected), folder)
    for rows in (scores, turns, calls):
        require({key(r) for r in rows} == expected, folder)
    lengths = {(r["arm"], r["name"]): r["bytes"] for r in previews}
    require(len(lengths) == len(previews) and set(lengths) == {(a, n) for a in BUILDS for n in REPLAY}, folder)
    for r in previews:
        if r["arm"] == "C+":
            require(r["bytes"] == lengths["C", r["name"]] and (r["name"] == "direct" or r["matchesC"] == "1"), r["name"])
    for row in scores:
        session = key(row)
        suite, task, _, arm = session
        siblings = [s for s in scores if key(s)[:3] == session[:3]]
        repeats = [s for s in scores if s["task"] == task and s["arm"] == arm]
        for pair in (siblings, repeats):
            require(sorted(r["order"] for r in pair) == ["1", "2"], session)
        ts = [t for t in turns if key(t) == session]
        cs = [c for c in calls if key(c) == session]
        require(all(r["order"] == row["order"] for r in ts + cs), session)
        expected_parts = ["2", "3", "4", "recall"] if task == "fill" else [task]
        require(len(ts) == int(row["turns"]) and [t["part"] for t in ts] == expected_parts, session)
        check_fields(row, ts, ("ms", "toolBytes", "reads", "rereads", "ranges", "searches", "shells", "errors", "innerErrors"))
        require(sum(int(t["passed"]) for t in ts) == int(row["passedTurns"]), session)
        require(int(row["passed"]) == int(all(t["passed"] == "1" for t in ts)), session)
        require([int(c["turn"]) for c in cs] == [i for i, t in enumerate(ts, 1) for _ in range(int(t["requests"]))], session)
        for i, t in enumerate(ts, 1):
            steps = [c for c in cs if c["turn"] == str(i)]
            require(t["turn"] == str(i) and [int(c["step"]) for c in steps] == list(range(1, len(steps)+1)), session)
            check_sums(t, steps)
        check_sums(row, cs)
        require((row["firstInput"], row["firstCached"], row["firstUncached"]) ==
                (cs[0]["input"], cs[0]["cached"], cs[0]["uncached"]) and
                int(row["followUncached"]) == sum(int(c["uncached"]) for c in cs[1:]), session)
        require(int(row["lostPrefixes"]) == sum(1 - int(c["historyPreserved"]) for c in cs[1:]) and
                int(row["toolChanges"]) == sum(int(c["toolsChanged"]) for c in cs[1:]) and
                int(row["systemChanges"]) == sum(int(c["systemChanged"]) for c in cs[1:]), session)
        for i, c in enumerate(cs):
            require(int(c["request"]) == i + 1 and 0 <= int(c["reasoning"]) <= int(c["output"]), session)
            require(int(c["input"]) == sum(int(c[k]) for k in ("cached", "uncached", "cacheWrite"))
                    and int(c["total"]) == int(c["input"]) + int(c["output"]), session)
            if i:
                prev = cs[i-1]
                require(int(c["historyPreserved"]) == int(c["previousMessages"] == c["commonMessages"]), session)
                growth = int(c["input"]) - int(prev["input"])
                require(int(c["inputDelta"]) == growth and
                        int(c["growthExcludingPreviousOutput"]) == growth - int(prev["output"]) and
                        int(c["previousInputMinusCached"]) == int(prev["input"]) - int(c["cached"]), session)
            else:
                require(c["inputDelta"] == c["growthExcludingPreviousOutput"] == c["previousInputMinusCached"] == "", session)
        if suite == "controlled" and row["passed"] == "1":
            require(len(cs) == 2 and cs[1]["appendedToolBytes"] == lengths[arm, task], session)
            require(cs[0]["actions"] == "run_code" + " read" * (12 if task == "short-titles" else 1)
                    and not cs[1]["actions"], session)
        if task == "fill" and ts[-1]["passed"] == "1":
            require(ts[-1]["requests"] == "1" and not cs[-1]["actions"], session)
    print("CSV verified:", len(scores), "sessions,", len(turns), "turns,", len(calls), "requests,",
          sum(int(c["total"]) for c in calls), "tokens,", len(previews), "offline replays")


def export(bench, out):
    replays = replay(bench.parent / "go-sections")
    main = trial(bench / "ds-sections", False, replays)
    fixed = trial(bench / "ds-controls", True, replays)
    require(read(bench / "ds-sections/builds.json")["A"] == read(bench / "ds-controls/builds.json")["A"], bench)
    require(read(bench / "ds-sections/reference.json")["wire"] == read(bench / "ds-controls/reference.json")["wire"], bench)
    require(read(bench / "ds-sections/builds.json")["A"]["sha256"]
            == read(bench / "ds-focus-v2/builds.json")["B"]["sha256"], bench)
    datasets = [a + b for a, b in zip(main, fixed)]
    out.mkdir(exist_ok=True, parents=True)
    for suffix, rows in zip(("", "-turns", "-requests"), datasets):
        write_csv(out / ("benchmark-go-reverse" + suffix + ".csv"), rows)
    rows = [{k: int(v) if isinstance(v, bool) else v for k, v in r.items() if k != "hash"}
            for r in replays.values()]
    write_csv(out / "benchmark-go-reverse-replay.csv", rows)
    verify_csv(out)
    for scores, turns, calls in (main, fixed):
        print(scores[0]["suite"], len(scores), "sessions", len(turns), "turns", len(calls), "requests")
        for arm in sorted({s["arm"] for s in scores}):
            group = [s for s in scores if s["arm"] == arm]
            indicators = ("passed", "requests", "firstUncached", "followUncached", "rereads", "ms")
            print(arm, totals(group), {k: sum(r[k] for r in group) for k in indicators})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bench", type=Path, default=ROOT / "dist/benchmark-max1214")
    parser.add_argument("--out", type=Path, default=ROOT / "dist/go-sections/report")
    parser.add_argument("--check-csv", metavar="FOLDER", type=Path, help="only check the published CSVs")
    args = parser.parse_args()
    if args.check_csv:
        verify_csv(args.check_csv)
    else:
        export(args.bench, args.out)
