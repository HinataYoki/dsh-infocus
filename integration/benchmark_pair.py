"""Audit the OpenCode Go paired trial offline. No credentials or model requests.

Run with python -X utf8 integration/benchmark_pair.py
Requires the private DSH trial archives under dist/benchmark-max1214/ds-focus-v2.
"""
import argparse
import hashlib
import json
from datetime import datetime
from pathlib import Path

from token_audit import read_csv, require, write_csv


ROOT = Path(__file__).resolve().parents[1]
MODEL = "opencode-go/deepseek-v4.1-flash"


def read(path):
    return json.loads(path.read_bytes())


def totals(rows):
    values = {k: sum(r[k] for r in rows) for k in
              ("input", "uncached", "cached", "cacheWrite", "output", "reasoning", "total")}
    values["hitPct"] = round(100 * values["cached"] / values["input"], 2)
    return values


def audit(path, meta, tasks, info):
    s = read(path)
    net = read(path.with_name("requests.json"))
    require(s["model"] == s["upstream"] == s["settings"]["model"] == MODEL
            and s["preset"] == "focus_ptc" and s["version"] == "0.3.0-rc.2"
            and s["round"] == meta["repeat"] and s["settings"]["maxTokens"] == 384000
            and s["confirmed"] and not s.get("interruption") and not s.get("faults")
            and s["condition"] == meta["arm"] and s["sha256"] == info["sha256"]
            and s["settings"]["reasoning"] == "high" and s["settings"]["contextWindow"] == 1_000_000
            and not s["config"] and s["name"] == meta["task"], path)
    require([r["name"] for r in s["rows"]] == tasks, path)
    calls, turns, questions = [], [], []
    for turn, r in enumerate(s["rows"], 1):
        label = (path, turn)
        require(r["reason"] == "completed" and r["model"] == MODEL
                and not r.get("gradeError") and r["requestStatsMatched"]
                and len(r["actions"]) == len(r["requestUsage"]) == r["requests"], label)
        questions.append((r["fixture"], r["questionHash"]))
        batch = []
        for step, (u, actions) in enumerate(zip(r["requestUsage"], r["actions"]), 1):
            i = len(calls)
            n = net[i]
            require(n["status"] == 200 and n["returnedModel"] == n["model"] == MODEL
                    and n["effort"] == "high" and n["maxTokens"] == 384000 and u["networkRequest"] == i + 1
                    and n["usageTotal"] == n["generated"] + n["prompt"] and n["generated"] == u["output"]
                    and n["prompt"] == u["input"] == u["cached"] + u["uncached"] + u["cacheWrite"]
                    and n["cachedReply"] == u["cached"] and 0 <= n["reasonTokens"] <= u["output"], (label, i))
            require(n["toolsChanged"] == (n["toolsHash"] != net[i-1 if i else 0]["toolsHash"])
                    and n["previousMessages"] == (net[i-1]["messages"] if i else 0)
                    and n["historyPreserved"] == (n["common"] == n["previousMessages"]), (label, i))
            usage = {key: u[key] for key in ("input", "uncached", "cached", "cacheWrite", "output")}
            ms = (datetime.fromisoformat(n["firstData"]) - datetime.fromisoformat(n["at"])).total_seconds() * 1000
            row = dict(**meta, turn=turn, step=step, request=i+1, **usage, reasoning=n["reasonTokens"],
                       total=n["usageTotal"], previousInputMinusCached=net[i-1]["prompt"]-u["cached"] if i else None,
                       inputDelta=n["prompt"]-net[i-1]["prompt"] if i else None, firstDataMs=round(ms),
                       appendedToolBytes=n["appendedToolBytes"], omittedMarkers=n["omitted"], spill=int(n["spill"]),
                       duplicateNotice=int(n["dedup"]), testFailureMention=int(n["testFailed"]),
                       commonMessages=n["common"], previousMessages=n["previousMessages"],
                       historyPreserved=int(n["historyPreserved"]), toolsChanged=int(n["toolsChanged"]),
                       systemChanged=int(n["systemHash"] != net[0]["systemHash"]), actions=" ".join(actions))
            calls.append(row)
            batch.append(row)
        t = totals(batch)
        require(all(t[k] == r[k] for k in ("total", "output", "cached", "uncached", "cacheWrite")), label)
        turns.append(dict(**meta, turn=turn, part=r["name"], passed=int(r["passed"]), requests=len(batch),
                          **t, ms=r["elapsedMs"], toolBytes=r["toolBytes"], errors=r["errors"],
                          innerErrors=r["innerErrors"], correct=r.get("correct"), cells=r.get("cells")))
    require(len(calls) == len(net), path)
    usage = totals(calls)
    for k, field in (("cached", "cacheReadTokens"), ("uncached", "uncachedInputTokens"),
                     ("cacheWrite", "cacheWriteTokens"), ("output", "outputTokens")):
        require(usage[k] == s["u"][field], (path, k))
    follow = calls[1:]
    summary = dict(**meta, passed=int(all(r["passed"] for r in turns)), turns=len(turns),
                   passedTurns=sum(r["passed"] for r in turns), requests=len(calls), **usage,
                   firstInput=calls[0]["input"], firstCached=calls[0]["cached"], firstUncached=calls[0]["uncached"],
                   followUncached=sum(r["uncached"] for r in follow),
                   followHitPct=totals(follow)["hitPct"] if follow else None,
                   ms=sum(r["ms"] for r in turns), toolBytes=sum(r["toolBytes"] for r in turns),
                   peakToolBytes=max(r["appendedToolBytes"] for r in calls),
                   omittedMarkers=sum(r["omittedMarkers"] for r in calls),
                   lostPrefixes=sum(1-r["historyPreserved"] for r in follow),
                   systemChanges=sum(r["systemChanged"] for r in follow),
                   toolChanges=sum(r["toolsChanged"] for r in follow))
    return summary, turns, calls, (questions, net[0]["toolsHash"], net[0]["systemHash"]), s["started"], s["ended"]


def collect(root, partial=False, arms=("A", "B")):
    builds = read(root / "builds.json")
    plan = read(root / "plan.json")
    reference = root.parent / "high011/by-task.csv"
    frozen = {r["task"]: r for r in read_csv(reference) if r["version"] == "0.1.1"
              and r["model"] == "ds" and r["group"] == "public"} if reference.is_file() else {}
    require(len(arms) == len(set(arms)) == 2 and set(arms) == set(builds), root)
    for arm in arms:
        package = root.parent / builds[arm]["path"]
        require(hashlib.sha256(package.read_bytes()).hexdigest() == builds[arm]["sha256"], arm)
    scores, turns, calls = [], [], []
    for queue in plan.values():
        for group, name, repeat, order in queue:
            require(order in ("".join(arms), "".join(reversed(arms))), name)
            batch = []
            for position, arm in enumerate(order, 1):
                folder = "focus" if group == "long" else name + "--focus"
                path = root / f"main/r{repeat}/ds" / arm / group / folder / "summary.json"
                if partial and not path.exists():
                    break
                meta = dict(suite="public" if group == "public" else "targeted", task=name, repeat=repeat,
                            arm=arm, order=position)
                parts = ["2", "3", "4", "recall"] if group == "long" else [name]
                batch.append(audit(path, meta, parts, builds[arm]))
            if len(batch) != 2:
                continue
            require(batch[0][3] == batch[1][3] and batch[0][5] <= batch[1][4], (group, name, repeat))
            if frozen and group == "public":
                ref = frozen[name]
                require(batch[0][3][0] == [(ref["fixture"], ref["questionHash"])]
                        and builds["A"]["sha256"] == ref["sha256"], name)
            for score, local_turns, local_calls, *_ in batch:
                scores.append(score)
                turns.extend(local_turns)
                calls.extend(local_calls)
    return scores, turns, calls


def combine(root, partial):
    scores, turns, calls = collect(root, partial)
    if (root / "diagnostic").exists():
        extra = collect(root / "diagnostic", partial)
        for result, more in zip((scores, turns, calls), extra):
            for r in more:
                r["suite"] = "diagnostic"
            result.extend(more)
        for path in (root / "diagnostic/main").glob("r*/ds/*/*/*/summary.json"):
            original = read(root / "main" / path.relative_to(root / "diagnostic/main"))
            variant = read(path)
            require(variant["sha256"] == original["sha256"] and
                    [r["fixture"] for r in variant["rows"]] == [r["fixture"] for r in original["rows"]], path)
            require(variant["rows"][0]["questionHash"] != original["rows"][0]["questionHash"], path)
            if variant["name"] == "fill":
                require(all(r["questionHash"] != v["questionHash"]
                            for r, v in zip(original["rows"][:-1], variant["rows"][:-1])), path)
                require(variant["rows"][-1]["questionHash"] == original["rows"][-1]["questionHash"], path)
    return scores, turns, calls


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, default=ROOT / "dist/benchmark-max1214/ds-focus-v2")
    parser.add_argument("--out", type=Path, default=ROOT / "dist/go-audit")
    parser.add_argument("--partial", action="store_true", help="Only audit completed pairs.")
    args = parser.parse_args()
    scores, turns, calls = combine(args.archive, args.partial)
    print(f"{len(scores)//2} pairs, {len(turns)} turns, {len(calls)} requests")
    if scores:
        args.out.mkdir(exist_ok=True, parents=True)
        for suffix, rows in (("", scores), ("-turns", turns), ("-requests", calls)):
            write_csv(args.out / ("benchmark-go" + suffix + ".csv"), rows)
        passed = {(r["suite"], r["task"], r["repeat"], r["arm"]) for r in scores if r["passed"]}
        primary = [r for r in scores if r["suite"] != "diagnostic"]
        common = [r for r in primary if all((r["suite"], r["task"], r["repeat"], a) in passed for a in "AB")]
        for suite in ("public", "targeted", "primary", "common", "diagnostic"):
            subset = {"primary": primary, "common": common}.get(suite, [r for r in scores if r["suite"] == suite])
            for arm in ("A", "B"):
                g = [r for r in subset if r["arm"] == arm]
                if g:
                    print(suite, arm, f"{sum(r['passed'] for r in g)}/{len(g)}", totals(g),
                          {k: sum(r[k] for r in g) for k in ("requests", "firstUncached", "followUncached", "ms")})
