"""Supplement the original organization grader with source reconciliation.

Offline only. Requires jsonschema with date and date-time format support.
Usage: python integration/benchmark_organization.py FIXTURE_DIR OUTPUT.json [...]
"""
import argparse
import csv
import json
from collections import Counter
from pathlib import Path
from statistics import mean

from jsonschema import Draft7Validator, FormatChecker


def reconcile(source, output):
    def rows(name):
        folder = source / "data" if (source / "data").is_dir() else source
        with (folder / (name + ".csv")).open(encoding="utf-8-sig", newline="") as stream:
            return list(csv.DictReader(stream))

    def check(field, actual, expected):
        if actual != expected:
            raise ValueError(f"Mismatch with input CSV: {field}")

    schema = json.loads((source / "schema.json").read_bytes())
    checker = FormatChecker()
    if not {"date", "date-time"}.issubset(checker.checkers):
        raise RuntimeError("Install jsonschema[format] to validate dates")
    Draft7Validator(schema, format_checker=checker).validate(output)
    depts, people, projects = map(rows, ("departments", "employees", "projects"))
    submitted = output["organization"]["departments"]
    check("departments", Counter((d["id"], d["name"], d["budget"]) for d in submitted),
          Counter((d["id"], d["name"], int(d["budget"])) for d in depts))

    # Ignore order while retaining duplicates, identities and departmental membership.
    check("employees", Counter((d["id"], e["id"], e["name"], e["position"], e["years_of_service"],
                                tuple(sorted(e["skills"]))) for d in submitted for e in d["employees"]),
          Counter((e["department_id"], e["id"], e["name"], e["position"], int(e["years_of_service"]),
                   tuple(sorted(e["skills"].split(";")))) for e in people))
    check("projects", Counter((d["id"], p["name"], p["status"], p["deadline"], tuple(sorted(p["members"])))
                              for d in submitted for p in d["projects"]),
          Counter((p["department_id"], p["name"], p["status"], p["deadline"],
                   tuple(sorted(p["member_ids"].split(";")))) for p in projects))

    sizes = Counter(e["department_id"] for e in people)
    stats = output["statistics"]
    expected = {
        "totalEmployees": len(people),
        "departmentSizes": {d["name"]: sizes[d["id"]] for d in depts},
        "averageDepartmentBudget": mean(int(d["budget"]) for d in depts),
        "projectStatusDistribution": dict(Counter(p["status"] for p in projects)),
        "skillDistribution": dict(Counter(s for e in people for s in e["skills"].split(";"))),
        "averageYearsOfService": mean(int(e["years_of_service"]) for e in people),
    }
    for key, value in expected.items():
        check(key, stats[key], value)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("outputs", type=Path, nargs="+")
    args = parser.parse_args()
    for file in args.outputs:
        reconcile(args.source, json.loads(file.read_bytes()))
        print(f"{file}: schema, records and statistics match")
