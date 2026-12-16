"""Reconcile the two archived 0.1.1 high-effort runs. Offline, metadata only.

Run from the checkout: python -X utf8 integration/token_audit.py
Raw session artifacts in dist/benchmark-max1214 are not included in npm or git.
"""
import argparse
import csv
import json
from collections import defaultdict
from datetime import datetime
from pathlib import Path


def read_csv(path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def write_csv(path, rows):
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=rows[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def require(ok, where):
    if not ok:
        raise ValueError(f"Archive mismatch at {where}")


def archives(root):
    # Use the recorded run selection (including the P04 recovery). Exclude pilots.
    focus = {r["session"] for r in read_csv(root / "high011/by-task.csv")
             if r["version"] == "0.1.1" and r["task"] != "O08"}
    for session in sorted(focus):
        yield "high", root / "high011" / session / "summary.json"
    for group in ("peers011/main", "stock011/main"):
        for path in sorted((root / group).glob("r1/*/*/*/*/summary.json")):
            yield "high", path
    for phase, arm in (("pair", "focus"), ("silent", "deep")):
        for path in sorted((root / "deep296" / phase).glob(f"r1/*/{arm}/public/*/summary.json")):
            yield "pair", path


def reconcile(root, docs):
    published = {}
    for run, name in [("high", "benchmark-high"), ("pair", "benchmark-deep-ptc")]:
        for r in read_csv(docs / (name + ".csv")):
            key = run, r["model"], r["package"], r["preset"], r["suite"], r["task"]
            require(key not in published, key)
            published[key] = r
    pair = {(r["model"], r["preset"], r["task"], int(r["request"])): r
            for r in read_csv(docs / "benchmark-deep-ptc-requests.csv")}
    packages = dict(focus="dsh-infocus", standard="deepseek-harness", ptc="deepseek-harness",
                    ops="dsh-ops", live="dsh-live-compact", flash="dsh-flash-presets", deep="dsh-deep-ptc-mode")
    turns, calls = [], []
    for session, (run, path) in enumerate(archives(root), start=1):
        s = json.loads(path.read_bytes())
        net = json.loads(path.with_name("requests.json").read_bytes())
        require(s["confirmed"] and not s.get("interruption") and s["settings"]["reasoning"] == "high", path)
        index = 0
        previous = None
        prior_output = 0
        baseline = s["rows"][0]["requestUsage"][0]["input"]
        for turn, r in enumerate(s["rows"], start=1):
            key = run, s["model"], packages[s["key"]], s["preset"], s["group"], r["name"]
            expected = published.pop(key)
            require(r["requestStatsMatched"] and len(r["requestUsage"]) == int(expected["requests"]), key)
            require(r["toolBytes"] == int(expected["toolBytes"]), key)
            common = dict(run=run, session=session, model=s["model"], arm=s["key"], suite=s["group"],
                          task=r["name"], turn=turn, passed=expected["passed"])
            part = []
            for step, u in enumerate(r["requestUsage"], start=1):
                n = net[index]
                index += 1
                require(n["status"] == 200 and n["returnedModel"] == s["model"] and n["effort"] == "high"
                        and u["networkRequest"] == index and n["prompt"] == u["input"]
                        and n["generated"] == u["output"] and n["usageTotal"] == u["input"] + u["output"]
                        and u["input"] == u["uncached"] + u["cached"] + u["cacheWrite"]
                        and 0 <= n["reasonTokens"] <= u["output"], (key, index))
                usage = {k: u[k] for k in ("input", "cached", "uncached", "cacheWrite", "output")}
                usage.update(reasoning=n["reasonTokens"], total=n["usageTotal"])
                if run == "pair":
                    listed = pair.pop((s["model"], s["preset"], r["name"], index))
                    require(all(int(listed[k]) == v for k, v in usage.items()), (key, index))
                phase = "first" if index == 1 else "turn" if step == 1 else "step"
                change = u["input"] - previous["input"] if previous else None
                # Signed accounting identities only. Output and input replay may tokenize differently.
                residual = change - previous["output"] if previous else None
                gap = previous["input"] - u["cached"] if previous else None
                if previous:
                    require(u["uncached"] + u["cacheWrite"] == change + gap, (key, index))
                idle = (datetime.fromisoformat(n["at"]) - datetime.fromisoformat(net[index-2]["finishedAt"])
                        ).total_seconds() if previous else None
                actions = r["actions"][step-1] if len(r["actions"]) == len(r["requestUsage"]) else None
                row = dict(**common, request=index, step=step, phase=phase, **usage,
                           otherOutput=u["output"] - n["reasonTokens"], hitPct=round(100*u["cached"]/u["input"], 3),
                           inputDelta=change, deltaMinusPreviousOutput=residual, previousInputMinusCached=gap,
                           sessionFirstInput=baseline, priorOutputSum=prior_output,
                           remainingInput=u["input"] - baseline - prior_output,
                           systemChanged=int(bool(previous) and n["systemHash"] != net[index-2]["systemHash"]),
                           systemBytesAtStart=s["rows"][0]["first"]["sysBytes"], requestBytes=n["bytes"],
                           gapSeconds=idle, finish=n["finish"], actions=" ".join(actions) if actions is not None else "?")
                part.append(row)
                prior_output += u["output"]
                previous = row
            totals = {k: sum(x[k] for x in part) for k in usage}
            require(all(int(expected[k]) == v for k, v in totals.items()), key)
            calls.extend(part)
            turns.append(dict(**common, requests=len(part), **totals, otherOutput=totals["output"]-totals["reasoning"],
                              hitPct=round(100*totals["cached"]/totals["input"], 3),
                              firstInput=part[0]["input"], lastInput=part[-1]["input"],
                              systemBytesAtStart=part[0]["systemBytesAtStart"], toolBytes=r["toolBytes"],
                              argsBytes=r["argsBytes"], innerErrors=r["innerErrors"], errors=r["errors"],
                              systemChanges=sum(x["systemChanged"] for x in part)))
        require(index == len(net), path)
    require(not published and not pair, (len(published), len(pair)))
    return turns, calls


def summarize(calls):
    groups = defaultdict(list)
    for r in calls:
        groups[r["run"], r["model"], r["arm"], r["suite"]].append(r)
    for (run, model, arm, suite), rows in sorted(groups.items()):
        starts = [r for r in rows if r["phase"] == "first"]
        follow = [r for r in rows if r["phase"] != "first"]
        turns = [r for r in rows if r["step"] == 1]
        totals = {k: sum(r[k] for r in rows) for k in
                  ("input", "cached", "uncached", "cacheWrite", "output", "reasoning", "otherOutput", "total")}
        baseline = sum(r["sessionFirstInput"] for r in rows)
        replay = sum(r["priorOutputSum"] for r in rows)
        rest = sum(r["remainingInput"] for r in rows)
        require(baseline + replay + rest == totals["input"], (run, model, arm, suite))
        yield dict(run=run, model=model, arm=arm, suite=suite, sessions=len(starts), turns=len(turns),
                   passed=sum(int(r["passed"]) for r in turns), requests=len(rows), **totals,
                   hitPct=round(100 * totals["cached"] / totals["input"], 3),
                   meanFirstInput=round(sum(r["input"] for r in starts) / len(starts), 3),
                   firstUncached=sum(r["uncached"] for r in starts),
                   followUncached=sum(r["uncached"] for r in follow),
                   followHitPct=round(100 * sum(r["cached"] for r in follow) /
                                      sum(r["input"] for r in follow), 3) if follow else None,
                   baselineRepeated=baseline, priorOutputRepeated=replay, weightedResidual=rest,
                   largeGaps=sum(abs(r["previousInputMinusCached"]) > 128 for r in follow))


if __name__ == "__main__":
    repo = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, default=repo / "dist/benchmark-max1214")
    parser.add_argument("--out", type=Path, default=repo / "dist/token-audit")
    args = parser.parse_args()
    turns, calls = reconcile(args.archive, repo / "docs")
    args.out.mkdir(exist_ok=True, parents=True)
    write_csv(args.out / "turns.csv", turns)
    write_csv(args.out / "requests.csv", calls)
    write_csv(args.out / "summary.csv", list(summarize(calls)))
    print(f"Verified {len(turns)} turns and {len(calls)} requests.")
