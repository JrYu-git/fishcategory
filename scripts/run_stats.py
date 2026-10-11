#!/usr/bin/env python3
"""Run primary t-tests plus design-matched rank-based sensitivity checks."""

import argparse
import json
import math
import os
import sys
import warnings

import numpy as np
import pandas as pd
import scipy
from scipy import stats

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from statistics_support import build_chart_data, build_sensitivity_analyses, build_distribution_diagnostics, build_standardized_effect_interval, build_missing_sensitivity


VERSION = "0.3.0"
MAX_CSV_ROWS = 250_000
MISSING_TOKENS = {"", "na", "n/a", "n.a.", "null", "none", "nan", "missing", "unknown", "."}


def emit_error(message, *, details=None):
    payload = {"error": str(message)}
    if details is not None:
        payload["details"] = details
    print(json.dumps(payload, ensure_ascii=False, allow_nan=False))
    return 2


def is_missing(series):
    return series.astype("string").str.strip().str.casefold().isin(MISSING_TOKENS)


def parse_numeric_column(frame, name):
    raw = frame[name].astype("string").str.strip()
    missing = is_missing(raw)
    numeric = pd.to_numeric(raw.mask(missing), errors="coerce")
    values = numeric.to_numpy(dtype=float, na_value=np.nan)
    nonnumeric = (~missing.to_numpy()) & np.isnan(values)
    nonfinite = (~np.isnan(values)) & (~np.isfinite(values))
    invalid = nonnumeric | nonfinite
    if invalid.any():
        rows = (np.flatnonzero(invalid)[:10] + 1).tolist()
        raise ValueError(
            f'Column "{name}" has {int(invalid.sum())} non-numeric or non-finite value(s); '
            f"first affected data row(s): {rows}. Correct them before analysis."
        )
    return values, missing.to_numpy(dtype=bool)


def finite_or_none(value):
    if value is None:
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def validate_pairing(frame, pairing_key, row_order_confirmed):
    if pairing_key:
        if pairing_key not in frame.columns:
            raise ValueError(f'Pairing key column "{pairing_key}" was not found.')
        key_values = frame[pairing_key].astype("string").str.strip()
        missing = is_missing(key_values)
        if bool(missing.any()):
            raise ValueError(f'Pairing key "{pairing_key}" has {int(missing.sum())} missing value(s).')
        duplicates = int(key_values.duplicated(keep="first").sum())
        if duplicates:
            raise ValueError(f'Pairing key "{pairing_key}" has {duplicates} duplicate value(s).')
        if row_order_confirmed:
            raise ValueError("Use either pairing_key or row_order_confirmed, not both.")
        return "id_column"
    if not row_order_confirmed:
        raise ValueError("Paired analysis requires a unique pairing_key or explicit confirmation that row order matches experimental units.")
    return "user_confirmed_row_order"


def run(args):
    try:
        source = sys.stdin.buffer if args.csv == "-" else args.csv
        frame = pd.read_csv(
            source,
            dtype=str,
            keep_default_na=False,
            encoding="utf-8-sig",
            on_bad_lines="error",
            skip_blank_lines=True,
            nrows=MAX_CSV_ROWS + 1,
        )
        if len(frame) > MAX_CSV_ROWS:
            raise ValueError(f"CSV exceeds the {MAX_CSV_ROWS:,} data-row limit.")
        frame.columns = [str(name).strip() for name in frame.columns]
        if frame.empty and len(frame.columns) == 0:
            raise ValueError("CSV has no header or data rows.")
        if args.data_layout == "wide" and args.before not in frame.columns:
            raise ValueError(f'Column "{args.before}" was not found.')
        if args.data_layout == "wide" and args.after not in frame.columns:
            raise ValueError(f'Column "{args.after}" was not found.')
        if args.before == args.after:
            raise ValueError("Before and after columns must be different.")
        if args.data_layout == "long":
            if args.design != "independent" or not args.group_column or not args.value_column:
                raise ValueError("Long layout requires independent design, group_column, and value_column.")
            if args.group_column == args.value_column or args.group_column not in frame.columns or args.value_column not in frame.columns:
                raise ValueError("The long-layout group and value columns must be distinct CSV headers.")

        pairing_basis = "not_applicable"
        if args.design == "paired":
            pairing_basis = validate_pairing(frame, args.pairing_key, args.row_order_confirmed)
        elif args.pairing_key or args.row_order_confirmed:
            raise ValueError("Independent analysis must not specify paired-data mapping options.")

        if args.data_layout == "long":
            labels = frame[args.group_column].astype(str).str.strip()
            valid = labels.isin([args.before, args.after])
            if not bool(valid.all()):
                raise ValueError("Long-layout group values must match exactly the two selected group labels.")
            before_values, missing_before_mask = parse_numeric_column(frame.loc[labels == args.before], args.value_column)
            after_values, missing_after_mask = parse_numeric_column(frame.loc[labels == args.after], args.value_column)
        else:
            before_values, missing_before_mask = parse_numeric_column(frame, args.before)
            after_values, missing_after_mask = parse_numeric_column(frame, args.after)
        missing_before = int(missing_before_mask.sum())
        missing_after = int(missing_after_mask.sum())
        missing_sensitivity = None
        if args.missing_sensitivity_policy == "scale_bounds":
            before_for_bounds = [None if missing else float(value) for value, missing in zip(before_values, missing_before_mask)]
            after_for_bounds = [None if missing else float(value) for value, missing in zip(after_values, missing_after_mask)]
            missing_sensitivity = build_missing_sensitivity(args.design, before_for_bounds, after_for_bounds, args.outcome_min, args.outcome_max)
        if args.outcome_min is not None:
            observed = np.concatenate([before_values[~missing_before_mask], after_values[~missing_after_mask]])
            outside = int(np.count_nonzero((observed < args.outcome_min) | (observed > args.outcome_max)))
            if outside:
                raise ValueError(f"{outside} observed measurement(s) fall outside the user-confirmed outcome range [{args.outcome_min}, {args.outcome_max}]. Correct the CSV or confirm the true scale before analysis.")

        if args.design == "paired":
            incomplete = missing_before_mask | missing_after_mask
            dropped_pairs = int(incomplete.sum())
            if dropped_pairs and not args.allow_incomplete_cases:
                raise ValueError(
                    f"Missing measurements affect {dropped_pairs} matched pair(s) "
                    f"({missing_before} before value(s), {missing_after} after value(s)). "
                    "Obtain explicit approval to exclude incomplete cases or correct the data."
                )
            keep = ~incomplete
            x = before_values[keep]
            y = after_values[keep]
            n = int(keep.sum())
            if n < 2:
                raise ValueError("At least two complete matched pairs are required.")

            diff = y - x
            mean_diff = float(np.mean(diff))
            sd_diff = float(np.std(diff, ddof=1))
            se = sd_diff / math.sqrt(n)
            degrees_of_freedom = float(n - 1)
            effect_name = "cohens_dz"
            effect_size = mean_diff / sd_diff if sd_diff > 0 else None
            test_name = "paired_t_test"
            method_id = "paired_t_test_mean_difference_v1"
            if sd_diff == 0:
                statistic = 0.0 if mean_diff == 0 else None
                p_value = 1.0 if mean_diff == 0 else 0.0
                ci_lower = ci_upper = mean_diff
                constant_difference = True
            else:
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", RuntimeWarning)
                    result = stats.ttest_rel(y, x, alternative="two-sided")
                statistic = finite_or_none(result.statistic)
                p_value = finite_or_none(result.pvalue)
                critical = float(stats.t.ppf(1 - args.alpha / 2, degrees_of_freedom))
                ci_lower = mean_diff - critical * se
                ci_upper = mean_diff + critical * se
                constant_difference = False
            n_before = n_after = n
            dropped_before = dropped_after = dropped_pairs
            mean_before = float(np.mean(x))
            mean_after = float(np.mean(y))
        else:
            if (missing_before or missing_after) and not args.allow_incomplete_cases:
                raise ValueError(
                    f"Missing measurements were found ({missing_before} before value(s), {missing_after} after value(s)). "
                    "Obtain explicit approval to exclude incomplete cases or correct the data."
                )
            x = before_values[~missing_before_mask]
            y = after_values[~missing_after_mask]
            n_before, n_after = int(len(x)), int(len(y))
            if n_before < 2 or n_after < 2:
                raise ValueError("At least two numeric observations in each independent group are required.")

            mean_before = float(np.mean(x))
            mean_after = float(np.mean(y))
            mean_diff = mean_after - mean_before
            var_before = float(np.var(x, ddof=1))
            var_after = float(np.var(y, ddof=1))
            variance_of_difference = var_before / n_before + var_after / n_after
            se = math.sqrt(variance_of_difference)
            denominator = (var_before / n_before) ** 2 / (n_before - 1) + (var_after / n_after) ** 2 / (n_after - 1)
            degrees_of_freedom = variance_of_difference**2 / denominator if denominator > 0 else float(n_before + n_after - 2)
            pooled_sd = math.sqrt(((n_before - 1) * var_before + (n_after - 1) * var_after) / (n_before + n_after - 2))
            effect_name = "cohens_d"
            effect_size = mean_diff / pooled_sd if pooled_sd > 0 else None
            test_name = "welch_independent_t_test"
            method_id = "welch_t_test_mean_difference_v1"
            if se == 0:
                statistic = 0.0 if mean_diff == 0 else None
                p_value = 1.0 if mean_diff == 0 else 0.0
                ci_lower = ci_upper = mean_diff
                constant_difference = True
            else:
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", RuntimeWarning)
                    result = stats.ttest_ind(y, x, equal_var=False, alternative="two-sided")
                statistic = finite_or_none(result.statistic)
                p_value = finite_or_none(result.pvalue)
                degrees_of_freedom = float(result.df)
                critical = float(stats.t.ppf(1 - args.alpha / 2, degrees_of_freedom))
                ci_lower = mean_diff - critical * se
                ci_upper = mean_diff + critical * se
                constant_difference = False
            dropped_before, dropped_after = missing_before, missing_after

        sensitivity_analyses = build_sensitivity_analyses(args.design, [float(value) for value in x], [float(value) for value in y])
        chart_data = build_chart_data(args.design, [float(value) for value in x], [float(value) for value in y])
        distribution_diagnostics = build_distribution_diagnostics(args.design, [float(value) for value in x], [float(value) for value in y])
        standardized_effect = build_standardized_effect_interval(args.design, effect_size, int(n_before), int(n_after), args.alpha)
        notes = [
            "Hedges g and its normal-approximation interval are supplementary standardized summaries; the interval is approximate and does not determine the raw-unit practical-threshold verdict.",
            "IQR-fence counts and moment skewness are descriptive diagnostics; no observations were automatically removed or methods switched on that basis.",
            "Two-sided t-test of a zero mean difference; the p-value does not test the practical threshold.",
            "The confidence interval assumes the selected t-test model is appropriate for the design and data.",
        ]
        if constant_difference:
            notes.append("Observed differences had zero variance; the interval is degenerate and the standardized effect size is undefined.")
        if dropped_before or dropped_after:
            notes.append("Incomplete observations were excluded only because allow_incomplete_cases was explicitly enabled.")

        output = {
            "implementation_version": VERSION,
            "software_versions": {
                "python": sys.version.split()[0],
                "numpy": np.__version__,
                "pandas": pd.__version__,
                "scipy": scipy.__version__,
            },
            "method_id": method_id,
            "design": args.design,
            "pairing_basis": pairing_basis,
            "test": test_name,
            "alternative": "two-sided",
            "before_column": args.before,
            "after_column": args.after,
            "pairing_key": args.pairing_key or None,
            "n_rows": int(len(frame)),
            "n_before": int(n_before),
            "n_after": int(n_after),
            "n_complete_pairs": int(n) if args.design == "paired" else None,
            "mean_before": mean_before,
            "mean_after": mean_after,
            "mean_difference_after_minus_before": mean_diff,
            "confidence_level": 1 - args.alpha,
            "mean_difference_ci": [finite_or_none(ci_lower), finite_or_none(ci_upper)],
            "statistic": finite_or_none(statistic),
            "degrees_of_freedom": finite_or_none(degrees_of_freedom),
            "p_value": finite_or_none(p_value),
            "effect_size_name": effect_name,
            "effect_size": finite_or_none(effect_size),
            "alpha": args.alpha,
            "missing_before": missing_before,
            "missing_after": missing_after,
            "dropped_incomplete_pairs": int(dropped_pairs) if args.design == "paired" else None,
            "dropped_before": int(dropped_before),
            "dropped_after": int(dropped_after),
            "non_numeric_before": 0,
            "non_numeric_after": 0,
            "notes": notes,
            "sensitivity_analyses": sensitivity_analyses,
            "chart_data": chart_data,
            "distribution_diagnostics": distribution_diagnostics,
            "standardized_effect": standardized_effect,
            "missing_sensitivity": missing_sensitivity,
        }
        print(json.dumps(output, ensure_ascii=False, allow_nan=False))
        return 0
    except Exception as error:  # The CLI contract always returns parseable JSON for tool failures.
        return emit_error(str(error))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", help="CSV file containing before and after columns")
    parser.add_argument("--before", required=True, help="Column for before/control measurements")
    parser.add_argument("--after", required=True, help="Column for after/treatment measurements")
    parser.add_argument("--design", choices=["paired", "independent"], required=True)
    parser.add_argument("--data-layout", choices=["wide", "long"], default="wide")
    parser.add_argument("--group-column", default="")
    parser.add_argument("--value-column", default="")
    parser.add_argument("--pairing-key", default="", help="Unique ID column for explicitly matched observations")
    parser.add_argument("--row-order-confirmed", action="store_true", help="Use row order only when the user explicitly confirmed it identifies matching units")
    parser.add_argument("--allow-incomplete-cases", action="store_true", help="Exclude incomplete observations only after explicit user approval")
    parser.add_argument("--alpha", type=float, default=0.05)
    parser.add_argument("--outcome-min", type=float)
    parser.add_argument("--outcome-max", type=float)
    parser.add_argument("--missing-sensitivity-policy", choices=["none", "scale_bounds"], default="none")
    args = parser.parse_args()

    if not 0 < args.alpha < 1:
        return emit_error("alpha must be greater than 0 and less than 1.")
    if (args.outcome_min is None) != (args.outcome_max is None) or (args.outcome_min is not None and (not math.isfinite(args.outcome_min) or not math.isfinite(args.outcome_max) or args.outcome_min >= args.outcome_max)):
        return emit_error("Provide both finite outcome bounds with minimum less than maximum.")
    if args.missing_sensitivity_policy == "scale_bounds" and args.outcome_min is None:
        return emit_error("scale_bounds sensitivity requires an outcome range.")
    if args.design == "paired" and not args.pairing_key and not args.row_order_confirmed:
        return emit_error("Paired analysis requires a pairing key or explicit user-confirmed row-order mapping.")
    if args.design == "independent" and (args.pairing_key or args.row_order_confirmed):
        return emit_error("Independent analysis must not specify paired-data mapping options.")

    return run(args)


if __name__ == "__main__":
    sys.exit(main())
