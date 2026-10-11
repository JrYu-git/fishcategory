#!/usr/bin/env python3
"""Portable stdlib runner for primary t-tests and rank-based sensitivity checks."""

import argparse
import csv
import io
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from statistics_support import build_chart_data, build_sensitivity_analyses, build_distribution_diagnostics, build_standardized_effect_interval, build_missing_sensitivity

VERSION = "0.3.0-portable"
MAX_CSV_ROWS = 250_000
MAX_CSV_FIELD_CHARS = 25 * 1024 * 1024
MISSING_TOKENS = {"", "na", "n/a", "n.a.", "null", "none", "nan", "missing", "unknown", "."}
BETA_EPSILON = 3.0e-14
BETA_MAX_ITERATIONS = 300
BETA_MINIMUM = 1.0e-300


def emit_error(message):
    print(json.dumps({"error": str(message)}, ensure_ascii=False, allow_nan=False))
    return 2


def finite_or_none(value):
    if value is None:
        return None
    value = float(value)
    return value if math.isfinite(value) else None


def is_missing(value):
    return str(value).strip().casefold() in MISSING_TOKENS


def beta_continued_fraction(a, b, x):
    qab, qap, qam = a + b, a + 1.0, a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < BETA_MINIMUM:
        d = BETA_MINIMUM
    d = 1.0 / d
    result = d
    for m in range(1, BETA_MAX_ITERATIONS + 1):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < BETA_MINIMUM:
            d = BETA_MINIMUM
        c = 1.0 + aa / c
        if abs(c) < BETA_MINIMUM:
            c = BETA_MINIMUM
        d = 1.0 / d
        result *= d * c

        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < BETA_MINIMUM:
            d = BETA_MINIMUM
        c = 1.0 + aa / c
        if abs(c) < BETA_MINIMUM:
            c = BETA_MINIMUM
        d = 1.0 / d
        delta = d * c
        result *= delta
        if abs(delta - 1.0) <= BETA_EPSILON:
            return result
    raise ArithmeticError("The Student t distribution did not converge.")


def regularized_beta(x, a, b):
    if not (a > 0.0 and b > 0.0):
        raise ValueError("The Student t degrees of freedom must be positive.")
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    log_factor = (math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b)
                  + a * math.log(x) + b * math.log1p(-x))
    factor = math.exp(log_factor) if log_factor > -745.0 else 0.0
    if x < (a + 1.0) / (a + b + 2.0):
        return factor * beta_continued_fraction(a, b, x) / a
    return 1.0 - factor * beta_continued_fraction(b, a, 1.0 - x) / b


def student_t_cdf(value, degrees_of_freedom):
    if value == 0.0:
        return 0.5
    x = degrees_of_freedom / (degrees_of_freedom + value * value)
    tail = 0.5 * regularized_beta(x, degrees_of_freedom / 2.0, 0.5)
    return 1.0 - tail if value > 0.0 else tail


def student_t_two_sided_p(value, degrees_of_freedom):
    x = degrees_of_freedom / (degrees_of_freedom + value * value)
    return min(1.0, max(0.0, regularized_beta(x, degrees_of_freedom / 2.0, 0.5)))


def student_t_ppf(probability, degrees_of_freedom):
    if not (0.0 < probability < 1.0):
        raise ValueError("The requested t quantile must be between 0 and 1.")
    if probability == 0.5:
        return 0.0
    if probability < 0.5:
        return -student_t_ppf(1.0 - probability, degrees_of_freedom)
    low, high = 0.0, 1.0
    while student_t_cdf(high, degrees_of_freedom) < probability:
        high *= 2.0
        if not math.isfinite(high):
            raise ArithmeticError("The Student t quantile did not converge.")
    for _ in range(100):
        middle = low + (high - low) / 2.0
        if middle == low or middle == high:
            break
        if student_t_cdf(middle, degrees_of_freedom) < probability:
            low = middle
        else:
            high = middle
    return low + (high - low) / 2.0


def mean(values):
    return math.fsum(values) / len(values)


def sample_variance(values):
    center = mean(values)
    return math.fsum((value - center) ** 2 for value in values) / (len(values) - 1)


def read_frame(source):
    if source == "-":
        text = io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8-sig", newline="")
        close_text = False
    else:
        text = open(source, "r", encoding="utf-8-sig", newline="")
        close_text = True
    try:
        csv.field_size_limit(MAX_CSV_FIELD_CHARS)
        reader = csv.reader(text, strict=True)
        headers = None
        for candidate in reader:
            if candidate:  # Match parseCsv: ignore physical blank lines before the header.
                headers = [str(name).strip() for name in candidate]
                break
        if not headers:
            raise ValueError("CSV has no header or data rows.")
        rows = []
        for row in reader:
            if not row:  # A physical blank line is not a CSV observation.
                continue
            if len(row) != len(headers):
                raise ValueError("CSV data row has a different number of cells than the header.")
            if len(rows) >= MAX_CSV_ROWS:
                raise ValueError(f"CSV exceeds the {MAX_CSV_ROWS:,} data-row limit.")
            rows.append([str(cell) for cell in row])
        return headers, rows
    finally:
        if close_text:
            text.close()


def parse_numeric_column(rows, index, name):
    values, missing, invalid = [], [], []
    for row_number, row in enumerate(rows, start=1):
        raw = str(row[index]).strip()
        if is_missing(raw):
            values.append(None)
            missing.append(True)
            continue
        try:
            value = float(raw)
        except (TypeError, ValueError):
            invalid.append(row_number)
            values.append(None)
            missing.append(False)
            continue
        if not math.isfinite(value):
            invalid.append(row_number)
            values.append(None)
            missing.append(False)
            continue
        values.append(value)
        missing.append(False)
    if invalid:
        raise ValueError(
            f'Column "{name}" has {len(invalid)} non-numeric or non-finite value(s); '
            f"first affected data row(s): {invalid[:10]}. Correct them before analysis."
        )
    return values, missing


def validate_pairing(headers, rows, pairing_key, row_order_confirmed):
    if pairing_key:
        if pairing_key not in headers:
            raise ValueError(f'Pairing key column "{pairing_key}" was not found.')
        key_index = headers.index(pairing_key)
        seen, missing_count, duplicate_count = set(), 0, 0
        for row in rows:
            value = str(row[key_index]).strip()
            if is_missing(value):
                missing_count += 1
            elif value in seen:
                duplicate_count += 1
            else:
                seen.add(value)
        if missing_count:
            raise ValueError(f'Pairing key "{pairing_key}" has {missing_count} missing value(s).')
        if duplicate_count:
            raise ValueError(f'Pairing key "{pairing_key}" has {duplicate_count} duplicate value(s).')
        if row_order_confirmed:
            raise ValueError("Use either pairing_key or row_order_confirmed, not both.")
        return "id_column"
    if not row_order_confirmed:
        raise ValueError("Paired analysis requires a unique pairing_key or explicit confirmation that row order matches experimental units.")
    return "user_confirmed_row_order"


def run(args):
    headers, rows = read_frame(args.csv)
    if args.data_layout == "wide" and args.before not in headers:
        raise ValueError(f'Column "{args.before}" was not found.')
    if args.data_layout == "wide" and args.after not in headers:
        raise ValueError(f'Column "{args.after}" was not found.')
    if args.before == args.after:
        raise ValueError("Before and after columns must be different.")
    pairing_basis = "not_applicable"
    if args.design == "paired":
        pairing_basis = validate_pairing(headers, rows, args.pairing_key, args.row_order_confirmed)
    elif args.pairing_key or args.row_order_confirmed:
        raise ValueError("Independent analysis must not specify paired-data mapping options.")

    if args.data_layout == "long":
        if args.design != "independent" or args.group_column not in headers or args.value_column not in headers or args.group_column == args.value_column:
            raise ValueError("Long layout requires independent design and distinct group/value CSV columns.")
        group_index, value_index = headers.index(args.group_column), headers.index(args.value_column)
        before_rows, after_rows = [], []
        for row in rows:
            label = str(row[group_index]).strip()
            if label == args.before:
                before_rows.append(row)
            elif label == args.after:
                after_rows.append(row)
            else:
                raise ValueError("Long-layout group values must match exactly the two selected group labels.")
        before_values, missing_before_mask = parse_numeric_column(before_rows, value_index, args.value_column)
        after_values, missing_after_mask = parse_numeric_column(after_rows, value_index, args.value_column)
    else:
        before_index, after_index = headers.index(args.before), headers.index(args.after)
        before_values, missing_before_mask = parse_numeric_column(rows, before_index, args.before)
        after_values, missing_after_mask = parse_numeric_column(rows, after_index, args.after)
    missing_before, missing_after = sum(missing_before_mask), sum(missing_after_mask)
    missing_sensitivity = None
    if args.missing_sensitivity_policy == "scale_bounds":
        missing_sensitivity = build_missing_sensitivity(args.design, before_values, after_values, args.outcome_min, args.outcome_max)
    if args.outcome_min is not None:
        observed = [value for value in before_values + after_values if value is not None]
        outside = sum(value < args.outcome_min or value > args.outcome_max for value in observed)
        if outside:
            raise ValueError(f"{outside} observed measurement(s) fall outside the user-confirmed outcome range [{args.outcome_min}, {args.outcome_max}]. Correct the CSV or confirm the true scale before analysis.")

    if args.design == "paired":
        incomplete = [left or right for left, right in zip(missing_before_mask, missing_after_mask)]
        dropped_pairs = sum(incomplete)
        if dropped_pairs and not args.allow_incomplete_cases:
            raise ValueError(
                f"Missing measurements affect {dropped_pairs} matched pair(s) "
                f"({missing_before} before value(s), {missing_after} after value(s)). "
                "Obtain explicit approval to exclude incomplete cases or correct the data."
            )
        before = [value for value, drop in zip(before_values, incomplete) if not drop]
        after = [value for value, drop in zip(after_values, incomplete) if not drop]
        n = len(before)
        if n < 2:
            raise ValueError("At least two complete matched pairs are required.")
        differences = [after_value - before_value for before_value, after_value in zip(before, after)]
        mean_difference = mean(differences)
        sd_difference = math.sqrt(sample_variance(differences))
        se = sd_difference / math.sqrt(n)
        degrees_of_freedom = float(n - 1)
        effect_name = "cohens_dz"
        effect_size = mean_difference / sd_difference if sd_difference > 0.0 else None
        test_name = "paired_t_test"
        method_id = "paired_t_test_mean_difference_v1"
        if sd_difference == 0.0:
            statistic = 0.0 if mean_difference == 0.0 else None
            p_value = 1.0 if mean_difference == 0.0 else 0.0
            ci_lower = ci_upper = mean_difference
            constant_difference = True
        else:
            statistic = mean_difference / se
            p_value = student_t_two_sided_p(statistic, degrees_of_freedom)
            critical = student_t_ppf(1.0 - args.alpha / 2.0, degrees_of_freedom)
            ci_lower, ci_upper = mean_difference - critical * se, mean_difference + critical * se
            constant_difference = False
        n_before = n_after = n
        dropped_before = dropped_after = dropped_pairs
        mean_before, mean_after = mean(before), mean(after)
    else:
        if (missing_before or missing_after) and not args.allow_incomplete_cases:
            raise ValueError(
                f"Missing measurements were found ({missing_before} before value(s), {missing_after} after value(s)). "
                "Obtain explicit approval to exclude incomplete cases or correct the data."
            )
        before = [value for value in before_values if value is not None]
        after = [value for value in after_values if value is not None]
        n_before, n_after = len(before), len(after)
        if n_before < 2 or n_after < 2:
            raise ValueError("At least two numeric observations in each independent group are required.")
        mean_before, mean_after = mean(before), mean(after)
        mean_difference = mean_after - mean_before
        var_before, var_after = sample_variance(before), sample_variance(after)
        variance_of_difference = var_before / n_before + var_after / n_after
        se = math.sqrt(variance_of_difference)
        denominator = (var_before / n_before) ** 2 / (n_before - 1) + (var_after / n_after) ** 2 / (n_after - 1)
        degrees_of_freedom = variance_of_difference ** 2 / denominator if denominator > 0.0 else float(n_before + n_after - 2)
        pooled_sd = math.sqrt(((n_before - 1) * var_before + (n_after - 1) * var_after) / (n_before + n_after - 2))
        effect_name = "cohens_d"
        effect_size = mean_difference / pooled_sd if pooled_sd > 0.0 else None
        test_name = "welch_independent_t_test"
        method_id = "welch_t_test_mean_difference_v1"
        if se == 0.0:
            statistic = 0.0 if mean_difference == 0.0 else None
            p_value = 1.0 if mean_difference == 0.0 else 0.0
            ci_lower = ci_upper = mean_difference
            constant_difference = True
        else:
            statistic = mean_difference / se
            p_value = student_t_two_sided_p(statistic, degrees_of_freedom)
            critical = student_t_ppf(1.0 - args.alpha / 2.0, degrees_of_freedom)
            ci_lower, ci_upper = mean_difference - critical * se, mean_difference + critical * se
            constant_difference = False
        dropped_before, dropped_after, dropped_pairs = missing_before, missing_after, None

    sensitivity_analyses = build_sensitivity_analyses(args.design, before, after)
    chart_data = build_chart_data(args.design, before, after)
    distribution_diagnostics = build_distribution_diagnostics(args.design, before, after)
    standardized_effect = build_standardized_effect_interval(args.design, effect_size, n_before, n_after, args.alpha)
    notes = [
        "Hedges g and its normal-approximation interval are supplementary standardized summaries; the interval is approximate and does not determine the raw-unit practical-threshold verdict.",
        "IQR-fence counts and moment skewness are descriptive diagnostics; no observations were automatically removed or methods switched on that basis.",
        "Two-sided t-test of a zero mean difference; the p-value does not test the practical threshold.",
        "The confidence interval assumes the selected t-test model is appropriate for the design and data.",
        "Student t probabilities and quantiles were computed with the Python standard library beta-function implementation.",
    ]
    if constant_difference:
        notes.append("Observed differences had zero variance; the interval is degenerate and the standardized effect size is undefined.")
    if dropped_before or dropped_after:
        notes.append("Incomplete observations were excluded only because allow_incomplete_cases was explicitly enabled.")

    output = {
        "implementation_version": VERSION,
        "software_versions": {"python": sys.version.split()[0], "numpy": "not used", "pandas": "not used", "scipy": "not used"},
        "method_id": method_id,
        "design": args.design,
        "pairing_basis": pairing_basis,
        "test": test_name,
        "alternative": "two-sided",
        "before_column": args.before,
        "after_column": args.after,
        "pairing_key": args.pairing_key or None,
        "n_rows": len(rows),
        "n_before": int(n_before),
        "n_after": int(n_after),
        "n_complete_pairs": int(n) if args.design == "paired" else None,
        "mean_before": mean_before,
        "mean_after": mean_after,
        "mean_difference_after_minus_before": mean_difference,
        "confidence_level": 1.0 - args.alpha,
        "mean_difference_ci": [finite_or_none(ci_lower), finite_or_none(ci_upper)],
        "statistic": finite_or_none(statistic),
        "degrees_of_freedom": finite_or_none(degrees_of_freedom),
        "p_value": finite_or_none(p_value),
        "effect_size_name": effect_name,
        "effect_size": finite_or_none(effect_size),
        "alpha": args.alpha,
        "missing_before": int(missing_before),
        "missing_after": int(missing_after),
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", help="CSV file containing before and after columns")
    parser.add_argument("--before", required=True)
    parser.add_argument("--after", required=True)
    parser.add_argument("--design", choices=["paired", "independent"], required=True)
    parser.add_argument("--data-layout", choices=["wide", "long"], default="wide")
    parser.add_argument("--group-column", default="")
    parser.add_argument("--value-column", default="")
    parser.add_argument("--pairing-key", default="")
    parser.add_argument("--row-order-confirmed", action="store_true")
    parser.add_argument("--allow-incomplete-cases", action="store_true")
    parser.add_argument("--alpha", type=float, default=0.05)
    parser.add_argument("--outcome-min", type=float)
    parser.add_argument("--outcome-max", type=float)
    parser.add_argument("--missing-sensitivity-policy", choices=["none", "scale_bounds"], default="none")
    args = parser.parse_args()
    if not 0.0 < args.alpha < 1.0:
        return emit_error("alpha must be greater than 0 and less than 1.")
    if (args.outcome_min is None) != (args.outcome_max is None) or (args.outcome_min is not None and (not math.isfinite(args.outcome_min) or not math.isfinite(args.outcome_max) or args.outcome_min >= args.outcome_max)):
        return emit_error("Provide both finite outcome bounds with minimum less than maximum.")
    if args.missing_sensitivity_policy == "scale_bounds" and args.outcome_min is None:
        return emit_error("scale_bounds sensitivity requires an outcome range.")
    if args.design == "paired" and not args.pairing_key and not args.row_order_confirmed:
        return emit_error("Paired analysis requires a pairing key or explicit user-confirmed row-order mapping.")
    if args.design == "independent" and (args.pairing_key or args.row_order_confirmed):
        return emit_error("Independent analysis must not specify paired-data mapping options.")
    try:
        return run(args)
    except Exception as error:
        return emit_error(str(error))


if __name__ == "__main__":
    sys.exit(main())
