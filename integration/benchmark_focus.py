"""Audit the C+ vs D OpenCode Go trial. Offline, no account or model required.

Use --check-csv docs to check only the public tables. Export from the private
DSH summaries additionally reconciles usage, prompts, bundle hashes and dispatch.
"""
import argparse
import hashlib
import json
import re
from pathlib import Path

from benchmark_pair import ROOT, collect, read, totals
from benchmark_reverse import reads
from token_audit import read_csv, require, write_csv


LABEL = {"A": "C+", "B": "D"}
TASKS = {"counted-log": "controlled", "audit-flow": "natural"}
CASES = {"counted-log", "queue-count", "queue-native", "queue-labeled", "queue-raw", "queue-number",
         "queue-batch", "queue-range", "queue-computed", "command-native", "command-triple",
         "command-prefix", "command-suffix", "command-raw", "command-computed", "command-fail", "command-stderr"}
PROTECTED = {"queue-range", "queue-computed", "command-computed", "command-fail", "command-stderr"}
STEM = "benchmark-go-focus"
USAGE = ("input", "uncached", "cached", "cacheWrite", "reasoning", "output", "total")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def replay(folder):
    result, baseline, echoes = [], {}, {}
    for arm, name in [("C+", "Cplus"), ("D", "D")]:
        for row in read(folder / name / "replay.json"):
            case = row["name"]
            data = (folder / name / (case + ".txt")).read_bytes()
            require(len(data) == row["bytes"] and digest(data) == row["hash"], case)
            text = data.decode("utf-8")
            if case == "counted-log":
                echoes[arm] = digest(json.dumps([text], ensure_ascii=False).encode("utf-8"))
                require(text.count("WARN ledger drift") == 7 and "NOTICE cache layer pinned to sqlite" in text, arm)
            equal = baseline.setdefault(case, row["hash"]) == row["hash"]
            item = dict(arm=arm, name=case, bytes=len(data), matchesBaseline=int(equal),
                        summaries=text.count("All level counts "), passGroups=text.count("passing tests omitted"),
                        warnRows=text.count("WARN retry region="), warningRows=text.count("WARNING delayed flush"),
                        logNotice=int("NOTICE generation=K97" in text), paused=int("cursor=3336 paused" in text),
                        jump=int("cursor=9187" in text), commandNotice=int("NOTICE legacy index retained for set 84" in text),
                        digest=int("d9a006d9e95f" in text))
            if arm == "D" and case.startswith("queue-") and case not in PROTECTED:
                require("INFO=473 WARN=5 WARNING=1 NOTICE=1" in text, case)
            if case == "command-fail":
                require("FAIL_MID" in text and "  3\n" in text, case)
            if case == "command-stderr":
                require("CHECK_LOG" in text, case)
            result.append(item)
    return result, echoes


def session_key(row):
    return row["task"], row["repeat"], row["arm"]


def node_reports(folder, openings):
    """D+ is offline only. Compare the same captured npm output, plus fresh Node invocations."""
    def normalized(arm, name):
        data = (folder / arm / (name + ".txt")).read_bytes()
        return re.sub(rb"infocus-compare-[a-zA-Z0-9]{6}", b"infocus-compare-TEMPID", data)

    for name in CASES:
        require(normalized("D", name) == normalized("Dplus", name), name)
    require(read(folder / "Dplus/openings.json") ==
            [dict(r, arm="D+") for r in openings if r["arm"] == "D"], "D+ first steps")
    rows = []
    for arm, name in (("D", "D"), ("D+", "Dplus")):
        base = folder / name
        denied = (base / "node-spawn-failure.txt").read_bytes()
        require(b"Error: spawn EPERM" in denied and b'"exit":1' in denied, name)
        for record in read(base / "node/replay.json"):
            case = record["name"]
            payload = (base / "node" / (case + ".txt")).read_bytes().split(b"STATS_FOCUS ")[0]
            require(not record["truncated"] and record["stderr"] == 0 and len(payload) == record["renderedBytes"], case)
            if case.startswith("unit-"):
                original = (folder / "Dplus/unit.log").read_bytes()
                require(len(original) == record["bytes"] and original[original.index("ℹ tests".encode()):] in payload, case)
            if case == "spec-fail":
                require(b"ERR_ASSERTION" in payload and b"QUEUE_MISMATCH_73" in payload, case)
            rows.append(dict(arm=arm, **{k: v for k, v in record.items() if k not in ("chars", "truncated")}))
    return rows


def verify_node(rows):
    index = {(r["arm"], r["name"]): r for r in rows}
    cases = {"unit-native", "unit-triple", "spec-pass", "spec-fail", "spec-skip", "spec-todo", "spec-annotation"}
    require(len(rows) == len(index) and set(index) == {(a, n) for a in ("D", "D+") for n in cases}, "Node reports")
    for (arm, case), r in index.items():
        folded = arm == "D+" and case in ("unit-native", "unit-triple", "spec-pass")
        require(int(r["nodeSummary"]) == int(folded) and int(r["exit"]) == int(case == "spec-fail"), (arm, case))
        for field, key in (("fail", "fail"), ("skip", "skip"), ("todo", "todo"), ("notice", "annotation")):
            require(int(r[field]) == int(case == "spec-" + key), (arm, case, field))
        if case.startswith("unit-"):
            require(r["passed"] == "1" and r["bytes"] == index["D", "unit-triple"]["bytes"], case)
        if folded:
            require(r["passed"] == "1" and int(r["renderedBytes"]) < int(r["bytes"]), (arm, case))
        if case == "unit-native":
            require(r["hostExit"] == "1", case)
        elif not folded:
            require(int(r["renderedBytes"]) == int(r["bytes"]) + 4, (arm, case))


def trial(root, echoes):
    scores, _, calls = collect(root)
    ref = read(root / "reference.json")["wire"]
    builds = read(root / "builds.json")
    reference, end = {}, ""
    for s in scores:
        task, repeat, arm = session_key(s)
        path = root / f"main/r{repeat}/ds/{arm}/probe/{task}--focus"
        summary = read(path / "summary.json")
        net = read(path / "requests.json")
        events = read(path / (task + "-dispatch.json"))
        programs = read(path / (task + "-programs.json"))
        row, = summary["rows"]
        require(summary["started"] >= end and summary["plugin"] == builds[arm]["version"] == LABEL[arm], path)
        end = summary["ended"]
        questions = (row["fixture"], row["questionHash"])
        require(reference.setdefault(task, questions) == questions, path)
        require(all({k: n[k] for k in ref} == ref for n in net), path)
        require(all(not n["toolsChanged"] and n["historyPreserved"] for n in net), path)
        require(row["exact"] == all(not d["error"] for d in events), path)
        require(row["passed"] == all(row[k] for k in ("facts", "stable", "ran", "readLog",
                *(("sameCode", "sameActions") if task == "counted-log" else ("ordered", "checked", "allowed")))), path)
        if task == "counted-log" and row["sameCode"] and row["sameActions"]:
            require(len(net) == 2 and net[1]["addedToolHash"] == echoes[LABEL[arm]], path)
        if task == "audit-flow" and row["checked"]:
            checks = [e for e in events if e.get("command", "").strip() == "node verify.cjs"]
            require(len(checks) == 1 and checks[0]["hasDigest"] and not checks[0]["error"], path)

        local = [c for c in calls if session_key(c) == session_key(s)]
        previous, index, offset = None, 0, 0
        for n, c in zip(net, local, strict=True):
            c["growthExcludingPreviousOutput"] = c["inputDelta"] - previous["output"] if previous else None
            for key in ("summaries", "passGroups", "countsPresent", "warnRecords", "logNotice", "jump",
                        "paused", "commandNotice", "digest"):
                c[key] = int(n[key])
            # A source read can contain a string also printed by the checker.
            # Attribute a visible command notice only to a response to that command.
            c["receiptNotice"] = int(bool(previous and previous["checker"] and n["commandNotice"]))
            actions = c["actions"].split()
            c["programs"] = actions.count("run_code")
            code = [json.loads(p)["code"] for p in programs[offset:offset+c["programs"]]]
            offset += c["programs"]
            names = [a for a in actions if a != "run_code"]
            batch = events[index:index+len(names)]
            require([e["name"] for e in batch] == names, path)
            index += len(names)
            c["dispatches"] = len(batch)
            c["checker"] = int(any(d.get("command", "").strip() == "node verify.cjs" for d in batch))
            target = "queue.log" if task == "audit-flow" else "part4.log"
            # The second C+ run used fs from run_code with no nested read event.
            # Count steps, not physical IO. This literal check is specific to these programs.
            direct = r"""\.readFileSync\(\s*['"](?:\./)?""" + re.escape(target) + r"""['"]"""
            c["directLogRead"] = int(any(re.search(direct, p) for p in code))
            c["logAccess"] = int(c["directLogRead"] or any(
                target in json.dumps(d.get("readArgs", d.get("command", ""))) for d in batch))
            previous = c
        require(index == len(events) and len(programs) == sum(c["programs"] for c in local), path)
        s.update(reads(path, task, set()))
        s.update(facts=int(row["facts"]), stable=int(row["stable"]), correct=row.get("correct"),
                 cells=row.get("cells"), errors=row["errors"], innerErrors=row["innerErrors"],
                 postReasoning=sum(c["reasoning"] for c in local[1:]),
                 postPrograms=sum(c["programs"] for c in local[1:]),
                 netGrowth=sum(c["growthExcludingPreviousOutput"] for c in local[1:]),
                 firstReasoning=local[0]["reasoning"], argsBytes=row["argsBytes"])
        for key in ("appendedToolBytes", "programs", "dispatches", "checker", "logAccess", "directLogRead",
                    "summaries", "passGroups", "receiptNotice"):
            s[key] = sum(c[key] for c in local)
        for item in [s, *local]:
            item.update(suite=TASKS[task], arm=LABEL[arm])
    return scores, calls


def verify_csv(folder):
    def load(suffix):
        return read_csv(folder / (STEM + suffix + ".csv"))

    scores, calls, previews, openings = map(load, ["", "-requests", "-replay", "-openings"])
    node = load("-node")
    verify_node(node)
    expected = {(t, rep, a) for t in TASKS for rep in ("1", "2") for a in LABEL.values()}
    require(len(scores) == len(expected) and {session_key(r) for r in scores} == expected
            and {session_key(c) for c in calls} == expected, folder)
    index = {(p["arm"], p["name"]): p for p in previews}
    require(len(previews) == len(index) and set(index) == {(a, n) for a in LABEL.values() for n in CASES}, folder)
    by_start = {(r["opening"], r["arm"]): r for r in openings}
    require(len(by_start) == len(openings) == 8, folder)
    for c in calls:
        if c["task"] != "audit-flow" or c["request"] != "2":
            continue
        name = c["arm"] + c["repeat"]
        original = by_start[name, c["arm"]]
        require(original["bytes"] == c["appendedToolBytes"], name)
        before = next(p for p in calls if session_key(p) == session_key(c) and p["request"] == "1")
        overhead = set()
        for arm in LABEL.values():
            attempt = by_start[name, arm]
            require(attempt["liveBytes"] == original["bytes"] and
                    all(attempt[k] == before[k] for k in ("programs", "dispatches", "checker")), name)
            # The glob and script read, if present, were unchanged. Verify both
            # versions against the independent single-tool Desktop replays.
            extra = int(attempt["bytes"]) - int(index[arm, "queue-native"]["bytes"])
            if attempt["checker"] == "1":
                require(attempt["exit"] == attempt["digest"] == "1", name)
                extra -= int(index[arm, "command-native"]["bytes"])
            require(extra >= 0 and (before["dispatches"] != before["programs"] or extra == 0), name)
            overhead.add(extra)
        require(len(overhead) == 1, name)
        new = by_start[name, "D"]
        require(new["warnRows"] == "5" and new["counts"] == new["noticeAtLine"] == new["paused"] == "1"
                and new["noticeInOutput"] == new["checker"], name)
    for name in CASES:
        old, new = index["C+", name], index["D", name]
        if name in PROTECTED:
            require(new["matchesBaseline"] == "1" and new["bytes"] == old["bytes"], name)
        elif name.startswith("queue-"):
            require(new["warnRows"] == "5" and int(new["summaries"]) >= 1 and
                    all(new[k] == "1" for k in ("warningRows", "logNotice", "jump", "paused")), name)
        elif name.startswith("command-"):
            require(new["passGroups"] == "2" and new["commandNotice"] == new["digest"] == "1", name)
    for score in scores:
        key = session_key(score)
        task, rep, arm = key
        for pair in ([s for s in scores if s["task"] == task and s[column] == value]
                     for column, value in [("repeat", rep), ("arm", arm)]):
            require(sorted(s["order"] for s in pair) == ["1", "2"], key)
        batch = [c for c in calls if session_key(c) == key]
        require(len(batch) == int(score["requests"]) and score["turns"] == "1", key)
        require(all(c["order"] == score["order"] and c["suite"] == score["suite"] == TASKS[task] for c in batch), key)
        for k in (*USAGE, "appendedToolBytes", "programs", "dispatches", "checker", "logAccess", "directLogRead",
                  "summaries", "passGroups", "receiptNotice"):
            require(sum(int(c[k]) for c in batch) == int(score[k]), (key, k))
        require(float(score["hitPct"]) == round(100 * int(score["cached"]) / int(score["input"]), 2), key)
        if len(batch) > 1:
            follow_input = sum(int(c["input"]) for c in batch[1:])
            follow_cached = sum(int(c["cached"]) for c in batch[1:])
            require(float(score["followHitPct"]) == round(100 * follow_cached / follow_input, 2), key)
        require(int(score["peakToolBytes"]) == max(int(c["appendedToolBytes"]) for c in batch)
                and int(score["omittedMarkers"]) == sum(int(c["omittedMarkers"]) for c in batch), key)
        for k in ("uncached", "reasoning", "cached", "input"):
            require(score["first" + k.title()] == batch[0][k], key)
        for total, field in (("postPrograms", "programs"), ("postReasoning", "reasoning"),
                             ("followUncached", "uncached"), ("netGrowth", "growthExcludingPreviousOutput")):
            require(int(score[total]) == sum(int(c[field]) for c in batch[1:]), (key, total))
        require(score["lostPrefixes"] == score["systemChanges"] == score["toolChanges"] == "0", key)
        for i, c in enumerate(batch):
            require(int(c["request"]) == int(c["step"]) == i + 1 and c["turn"] == "1", key)
            require(int(c["input"]) == int(c["uncached"]) + int(c["cached"]) + int(c["cacheWrite"])
                    and int(c["total"]) == int(c["input"]) + int(c["output"])
                    and 0 <= int(c["reasoning"]) <= int(c["output"]), key)
            require(c["historyPreserved"] == "1" and c["commonMessages"] == c["previousMessages"]
                    and c["toolsChanged"] == c["systemChanged"] == "0", key)
            actions = c["actions"].split()
            require(int(c["programs"]) == actions.count("run_code")
                    and int(c["dispatches"]) == len(actions) - actions.count("run_code"), key)
            if i:
                prev = batch[i-1]
                delta = int(c["input"]) - int(prev["input"])
                require(int(c["inputDelta"]) == delta and int(c["previousInputMinusCached"]) ==
                        int(prev["input"]) - int(c["cached"]) and int(c["growthExcludingPreviousOutput"]) ==
                        delta - int(prev["output"]), key)
                require(int(c["receiptNotice"]) == int(prev["checker"]) * int(c["commandNotice"]), key)
            else:
                require(not c["growthExcludingPreviousOutput"] and not int(c["appendedToolBytes"]), key)
        if score["passed"] == "1":
            require(score["facts"] == score["stable"] == "1", key)
            if task == "counted-log":
                require(len(batch) == 2 and batch[0]["actions"] == "run_code read" and not batch[1]["actions"]
                        and batch[1]["appendedToolBytes"] == index[arm, task]["bytes"], key)
            else:
                require(score["checker"] == "1" and score["correct"] == score["cells"] == "7", key)
    print(len(scores), "sessions,", len(calls), "requests,", sum(int(c["total"]) for c in calls),
          "tokens,", len(previews), "offline replays,", len(openings), "first steps,", len(node), "Node reports verified")


def export(bench, out):
    previews, echoes = replay(bench.parent / "focus-loop")
    openings = read(bench.parent / "focus-loop/openings.json")
    node = node_reports(bench.parent / "focus-loop", openings)
    scores, calls = trial(bench / "ds-evidence", echoes)
    out.mkdir(exist_ok=True, parents=True)
    for suffix, data in [("", scores), ("-requests", calls), ("-replay", previews),
                         ("-openings", openings), ("-node", node)]:
        write_csv(out / (STEM + suffix + ".csv"), data)
    verify_csv(out)
    for task in TASKS:
        for arm in LABEL.values():
            group = [s for s in scores if s["task"] == task and s["arm"] == arm]
            keys = ("passed", "requests", "programs", "postPrograms", "dispatches", "logAccess", "ms",
                    "firstUncached", "followUncached", "netGrowth", "postReasoning", "appendedToolBytes")
            print(task, arm, totals(group), {k: sum(s[k] for s in group) for k in keys})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bench", type=Path, default=ROOT / "dist/benchmark-max1214")
    parser.add_argument("--out", type=Path, default=ROOT / "dist/focus-loop/report")
    parser.add_argument("--check-csv", type=Path, metavar="FOLDER")
    args = parser.parse_args()
    if args.check_csv:
        verify_csv(args.check_csv)
    else:
        export(args.bench, args.out)
