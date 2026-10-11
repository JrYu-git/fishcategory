#!/usr/bin/env python3
"""Deterministic numerical contract checks for the portable stats runner."""

import json
import os
import subprocess
import sys
from pathlib import Path


EXTENSION_ROOT = Path(__file__).resolve().parents[1]
RUNNER = EXTENSION_ROOT / "scripts" / "run_stats_portable.py"


def run_case(csv_text, design, *, allow_incomplete=False):
    command = [
        sys.executable, str(RUNNER), "-", "--before=before", "--after=after",
        f"--design={design}",
    ]
    if design == "paired":
        command.append("--pairing-key=unit")
    if allow_incomplete:
        command.append("--allow-incomplete-cases")
    completed = subprocess.run(
        command, input=csv_text, text=True, encoding="utf-8", errors="replace",
        env={**os.environ, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"},
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False,
    )
    try:
        payload = json.loads(completed.stdout)
    except json.JSONDecodeError as error:
        raise AssertionError(
            f"Runner did not return JSON (exit {completed.returncode}): "
            f"stdout={completed.stdout!r}; stderr={completed.stderr!r}"
        ) from error
    return completed.returncode, payload


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def check_paired_primary_and_sensitivity():
    csv_text = "unit,before,after\nP01,1,2\nP02,1,3\nP03,1,4\nP04,1,5\n"
    status, result = run_case(csv_text, "paired")
    require(status == 0, f"paired runner failed: {result}")
    require(result["mean_difference_after_minus_before"] == 2.5, "paired mean difference changed")
    require(result["n_complete_pairs"] == 4, "paired sample count changed")
    tests = result["sensitivity_analyses"]
    require([item["method_id"] for item in tests] == [
        "wilcoxon_signed_rank_v1", "paired_sign_test_v1"
    ], "paired sensitivity methods or order changed")
    require(tests[0]["p_value_method"] == "exact_conditional_sign_permutation", "small paired Wilcoxon must be exact")
    require(tests[0]["p_value"] == 0.125, "paired Wilcoxon exact p-value mismatch")
    require(tests[1]["p_value_method"] == "exact_binomial", "small sign test must be exact")
    require(tests[1]["p_value"] == 0.125, "paired sign exact p-value mismatch")
    chart = result["chart_data"]
    summaries = {item["series_id"]: item for item in chart["series_summaries"]}
    require(chart["quantile_method"] == "linear_interpolation_r7", "chart quantile method changed")
    require(summaries["difference"]["n"] == 4, "paired difference summary count mismatch")
    require(summaries["difference"]["median"] == 2.5, "paired difference median mismatch")
    hist = chart["histogram"]
    require(sum(hist["series"][0]["counts"]) == 4, "paired histogram count mismatch")
    require("P01" not in json.dumps(result, ensure_ascii=False), "chart/result leaked participant IDs")
    require(all("values" not in item for item in chart["series_summaries"]), "chart summaries include raw value arrays")


def check_paired_zeros_and_ties():
    csv_text = (
        "unit,before,after\nP01,0,0\nP02,0,1\nP03,0,1\n"
        "P04,0,-1\nP05,0,2\nP06,0,-2\n"
    )
    status, result = run_case(csv_text, "paired")
    require(status == 0, f"paired zero/tie runner failed: {result}")
    signed_rank, sign = result["sensitivity_analyses"]
    require(signed_rank["n_used"] == 5, "Wilcoxon must exclude one zero difference")
    require(signed_rank["p_value_method"] == "exact_conditional_sign_permutation", "tied small Wilcoxon must use exact conditional method")
    require(any("零差值" in note for note in signed_rank["notes"]), "Wilcoxon zero handling must be disclosed")
    require(any("平均秩" in note for note in signed_rank["notes"]), "Wilcoxon tied ranks must be disclosed")
    require(sign["n_used"] == 5 and sign["statistic"] == 3, "sign test zero handling/count mismatch")
    require(sign["p_value"] == 1.0, "sign test exact p-value mismatch")
    hist = result["chart_data"]["histogram"]
    require(sum(hist["series"][0]["counts"]) == 6, "paired histogram must preserve all six complete differences")


def check_independent_rank_test_and_charts():
    csv_text = "before,after\n1,4\n2,5\n3,6\n"
    status, result = run_case(csv_text, "independent")
    require(status == 0, f"independent runner failed: {result}")
    require(result["mean_difference_after_minus_before"] == 3.0, "independent mean difference changed")
    require(result["n_before"] == 3 and result["n_after"] == 3, "independent group counts changed")
    test = result["sensitivity_analyses"][0]
    require(test["method_id"] == "mann_whitney_u_v1", "independent rank method mismatch")
    require(test["statistic"] == 9.0 and test["effect_size"] == 1.0, "Mann-Whitney U/effect mismatch")
    require(test["p_value_method"] == "exact_permutation_tie_aware", "small independent rank test must be exact")
    require(test["p_value"] == 0.1, "Mann-Whitney exact p-value mismatch")
    hist = result["chart_data"]["histogram"]
    counts = {item["series_id"]: sum(item["counts"]) for item in hist["series"]}
    require(counts == {"before": 3, "after": 3}, "independent histogram group counts mismatch")


def check_tied_independent_and_missing_gate():
    tied = "before,after\n1,2\n2,3\n2,3\n"
    status, result = run_case(tied, "independent")
    require(status == 0, f"tied independent runner failed: {result}")
    test = result["sensitivity_analyses"][0]
    require(test["p_value_method"] == "exact_permutation_tie_aware", "tied small groups must use tie-aware exact method")
    require(0.0 <= test["p_value"] <= 1.0, "tied exact p-value outside [0, 1]")
    missing = "unit,before,after\nP01,1,2\nP02,2,\nP03,3,4\n"
    status, error = run_case(missing, "paired")
    require(status != 0 and "explicit approval" in error.get("error", ""), "incomplete pairs must stop without explicit approval")


def main():
    checks = [
        check_paired_primary_and_sensitivity,
        check_paired_zeros_and_ties,
        check_independent_rank_test_and_charts,
        check_tied_independent_and_missing_gate,
    ]
    for check in checks:
        check()
        print(f"PASS {check.__name__}")
    print(f"Passed {len(checks)} deterministic numerical evaluation groups.")


if __name__ == "__main__":
    try:
        main()
    except AssertionError as error:
        print(f"FAIL {error}", file=sys.stderr)
        sys.exit(1)
