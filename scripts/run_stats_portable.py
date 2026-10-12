#!/usr/bin/env python3
"""Portable stdlib runner for primary t-tests and rank-based sensitivity checks."""

import argparse
import csv
import io
import json
import math
import os
import sys
from statistics import NormalDist

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from statistics_support import build_chart_data, build_sensitivity_analyses, build_distribution_diagnostics, build_standardized_effect_interval, build_missing_sensitivity

VERSION = "0.4.0-portable"
MAX_CSV_ROWS = 250_000
MAX_CSV_COLUMNS = 512
MAX_CSV_CELLS = 2_000_000
MAX_CSV_BYTES = 25 * 1024 * 1024
MAX_CSV_FIELD_CHARS = 25 * 1024 * 1024
MIN_SUPPORTED_ALPHA = 1e-12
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


def holm_adjust(p_values):
    order = sorted(range(len(p_values)), key=lambda index: p_values[index])
    adjusted = [1.0] * len(p_values)
    running = 0.0
    for rank, index in enumerate(order):
        running = max(running, (len(p_values) - rank) * p_values[index])
        adjusted[index] = min(1.0, running)
    return adjusted


def welch_pair(left, right, alpha):
    n_left, n_right = len(left), len(right)
    mean_difference = mean(right) - mean(left)
    var_left, var_right = sample_variance(left), sample_variance(right)
    if var_left <= 0.0 or var_right <= 0.0:
        raise ValueError("Welch multi-group analysis requires non-zero within-group variance in every group; inspect the data or use a design-appropriate method.")
    left_component, right_component = var_left / n_left, var_right / n_right
    variance = left_component + right_component
    se = math.sqrt(variance)
    df = variance ** 2 / (left_component ** 2 / (n_left - 1) + right_component ** 2 / (n_right - 1))
    statistic = mean_difference / se
    p_value = student_t_two_sided_p(statistic, df)
    critical = student_t_ppf(1.0 - alpha / 2.0, df)
    return {"mean_difference": mean_difference, "statistic": statistic, "degrees_of_freedom": df, "p_value": p_value, "confidence_interval": [mean_difference - critical * se, mean_difference + critical * se]}


def welch_group_analysis(group_values, missing_counts, labels, reference, comparison, alpha):
    summaries = [{"label": label, "n": len(group_values[label]), "missing": missing_counts[label], "mean": mean(group_values[label]), "standard_deviation": math.sqrt(sample_variance(group_values[label]))} for label in labels]
    variances = [sample_variance(group_values[label]) for label in labels]
    if any(variance <= 0.0 for variance in variances):
        raise ValueError("Welch multi-group analysis requires non-zero within-group variance in every group; inspect the data or use a design-appropriate method.")
    weights = [len(group_values[label]) / variance for label, variance in zip(labels, variances)]
    total_weight = math.fsum(weights)
    weighted_mean = math.fsum(weight * mean(group_values[label]) for weight, label in zip(weights, labels)) / total_weight
    k = len(labels)
    correction = math.fsum((1.0 - weight / total_weight) ** 2 / (len(group_values[label]) - 1) for weight, label in zip(weights, labels))
    numerator = math.fsum(weight * (mean(group_values[label]) - weighted_mean) ** 2 for weight, label in zip(weights, labels)) / (k - 1)
    f_statistic = numerator / (1.0 + (2.0 * (k - 2) / (k * k - 1)) * correction)
    df_denominator = (k * k - 1) / (3.0 * correction)
    f_x = df_denominator / (df_denominator + (k - 1) * f_statistic)
    omnibus_p = regularized_beta(f_x, df_denominator / 2.0, (k - 1) / 2.0)
    family_size = k * (k - 1) // 2
    pairs = []
    for index, left_label in enumerate(labels):
        for right_label in labels[index + 1:]:
            pairs.append({"group_1": left_label, "group_2": right_label, **welch_pair(group_values[left_label], group_values[right_label], alpha / family_size), "p_value_holm": None})
    adjusted = holm_adjust([item["p_value"] for item in pairs])
    for item, p_adjusted in zip(pairs, adjusted):
        item["p_value_holm"] = p_adjusted
    primary = welch_pair(group_values[reference], group_values[comparison], alpha / family_size)
    primary_index = next(i for i, item in enumerate(pairs) if {item["group_1"], item["group_2"]} == {reference, comparison})
    if pairs[primary_index]["group_1"] != reference:
        primary["mean_difference"] *= -1
        primary["statistic"] *= -1
        primary["confidence_interval"] = [-primary["confidence_interval"][1], -primary["confidence_interval"][0]]
    return {
        "method_id": "welch_one_way_anova_holm_v1",
        "omnibus": {"test": "welch_one_way_anova", "statistic": f_statistic, "df_numerator": k - 1, "df_denominator": df_denominator, "p_value": omnibus_p},
        "groups": summaries,
        "pairwise_comparisons": pairs,
        "primary_contrast": {"reference_group": reference, "comparison_group": comparison, **primary, "p_value_holm": adjusted[primary_index]},
        "multiplicity": {"p_value_method": "Holm step-down across all pairwise Welch tests", "confidence_interval_method": "Bonferroni simultaneous intervals across all pairwise Welch contrasts", "familywise_alpha": alpha},
    }


def log_choose(n, k):
    if k < 0 or k > n:
        return float("-inf")
    return math.lgamma(n + 1) - math.lgamma(k + 1) - math.lgamma(n - k + 1)


def fisher_exact_two_sided(success_reference, n_reference, success_comparison, n_comparison):
    total_n = n_reference + n_comparison
    total_success = success_reference + success_comparison
    observed = success_comparison
    minimum = max(0, n_comparison - (total_n - total_success))
    maximum = min(n_comparison, total_success)
    denominator = log_choose(total_n, n_comparison)
    log_probabilities = [
        log_choose(total_success, value)
        + log_choose(total_n - total_success, n_comparison - value)
        - denominator
        for value in range(minimum, maximum + 1)
    ]
    observed_log_probability = log_probabilities[observed - minimum]
    selected = [value for value in log_probabilities if value <= observed_log_probability + 1e-12]

    def log_sum_exp(values):
        pivot = max(values)
        return pivot + math.log(math.fsum(math.exp(value - pivot) for value in values))

    return min(1.0, max(0.0, math.exp(log_sum_exp(selected) - log_sum_exp(log_probabilities))))


def wilson_interval(successes, n, alpha):
    proportion = successes / n
    z = NormalDist().inv_cdf(1.0 - alpha / 2.0)
    z2 = z * z
    denominator = 1.0 + z2 / n
    center = (proportion + z2 / (2.0 * n)) / denominator
    half_width = z * math.sqrt(proportion * (1.0 - proportion) / n + z2 / (4.0 * n * n)) / denominator
    return max(0.0, center - half_width), min(1.0, center + half_width)


def newcombe_risk_difference(reference, comparison, alpha):
    n_reference, n_comparison = len(reference), len(comparison)
    events_reference = int(math.fsum(reference))
    events_comparison = int(math.fsum(comparison))
    proportion_reference = events_reference / n_reference
    proportion_comparison = events_comparison / n_comparison
    difference = proportion_comparison - proportion_reference
    low_reference, high_reference = wilson_interval(events_reference, n_reference, alpha)
    low_comparison, high_comparison = wilson_interval(events_comparison, n_comparison, alpha)
    lower = difference - math.sqrt((proportion_reference - low_reference) ** 2 + (high_comparison - proportion_comparison) ** 2)
    upper = difference + math.sqrt((high_reference - proportion_reference) ** 2 + (proportion_comparison - low_comparison) ** 2)
    interval = [max(-1.0, lower), min(1.0, upper)]
    p_value = fisher_exact_two_sided(events_reference, n_reference, events_comparison, n_comparison)
    return proportion_reference, proportion_comparison, difference, interval, p_value


def read_frame(source):
    if source == "-":
        raw = sys.stdin.buffer.read(MAX_CSV_BYTES + 1)
    else:
        with open(source, "rb") as source_file:
            raw = source_file.read(MAX_CSV_BYTES + 1)
    if len(raw) > MAX_CSV_BYTES:
        raise ValueError("CSV files must be no larger than 25 MB.")
    text = io.TextIOWrapper(io.BytesIO(raw), encoding="utf-8-sig", newline="")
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
        if len(headers) > MAX_CSV_COLUMNS:
            raise ValueError(f"CSV exceeds the supported {MAX_CSV_COLUMNS:,}-column limit.")
        rows = []
        total_cells = len(headers)
        for row in reader:
            if not row:  # A physical blank line is not a CSV observation.
                continue
            if len(row) != len(headers):
                raise ValueError("CSV data row has a different number of cells than the header.")
            total_cells += len(row)
            if total_cells > MAX_CSV_CELLS:
                raise ValueError(f"CSV exceeds the supported {MAX_CSV_CELLS:,}-cell limit.")
            if len(rows) >= MAX_CSV_ROWS:
                raise ValueError(f"CSV exceeds the {MAX_CSV_ROWS:,} data-row limit.")
            rows.append([str(cell) for cell in row])
        return headers, rows
    finally:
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
    if args.outcome_type == "binary" and args.design != "independent":
        raise ValueError("Binary outcomes currently require two independent groups; paired binary data require a dedicated McNemar analysis and are not supported.")
    if args.outcome_type == "binary" and args.missing_sensitivity_policy != "none":
        raise ValueError("Binary outcomes do not support continuous-scale missing-data sensitivity bounds.")
    if args.outcome_type == "binary" and args.outcome_min is not None:
        raise ValueError("Binary outcomes do not accept continuous-scale outcome bounds.")
    pairing_basis = "not_applicable"
    if args.design == "paired":
        pairing_basis = validate_pairing(headers, rows, args.pairing_key, args.row_order_confirmed)
    elif args.pairing_key or args.row_order_confirmed:
        raise ValueError("Independent analysis must not specify paired-data mapping options.")

    group_analysis = None
    group_value_sets = None
    group_missing_counts = None
    group_labels = json.loads(args.group_labels_json) if args.group_labels_json else None
    if group_labels is not None:
        if args.data_layout != "long" or args.design != "independent" or not isinstance(group_labels, list) or not 3 <= len(group_labels) <= 8 or any(not isinstance(label, str) or not label.strip() for label in group_labels) or len(set(group_labels)) != len(group_labels) or args.before not in group_labels or args.after not in group_labels:
            raise ValueError("Multi-group analysis requires 3–8 unique exact labels, long independent layout, and reference/comparison labels included in group_labels.")
        if args.missing_sensitivity_policy == "scale_bounds":
            raise ValueError("Outcome-range missing-data sensitivity is not implemented for multi-group analyses; use the prespecified complete-case policy without that sensitivity or wait for a supported multi-group method.")
    if args.data_layout == "long":
        if args.design != "independent" or args.group_column not in headers or args.value_column not in headers or args.group_column == args.value_column:
            raise ValueError("Long layout requires independent design and distinct group/value CSV columns.")
        group_index, value_index = headers.index(args.group_column), headers.index(args.value_column)
        selected_labels = group_labels if group_labels is not None else [args.before, args.after]
        group_rows = {label: [] for label in selected_labels}
        for row in rows:
            label = str(row[group_index]).strip()
            if label not in group_rows:
                raise ValueError("Long-layout group values must match exactly the selected group_labels.")
            group_rows[label].append(row)
        if group_labels is not None:
            group_value_sets, group_missing_counts = {}, {}
            for label in group_labels:
                values, missing = parse_numeric_column(group_rows[label], value_index, args.value_column)
                group_value_sets[label] = [value for value in values if value is not None]
                group_missing_counts[label] = sum(missing)
            if args.outcome_type == "binary":
                raise ValueError("Binary outcomes currently support exactly two independent groups; multi-group binary analysis is not supported.")
        before_values, missing_before_mask = parse_numeric_column(group_rows[args.before], value_index, args.value_column)
        after_values, missing_after_mask = parse_numeric_column(group_rows[args.after], value_index, args.value_column)
    else:
        before_index, after_index = headers.index(args.before), headers.index(args.after)
        before_values, missing_before_mask = parse_numeric_column(rows, before_index, args.before)
        after_values, missing_after_mask = parse_numeric_column(rows, after_index, args.after)
    missing_before, missing_after = sum(missing_before_mask), sum(missing_after_mask)
    missing_sensitivity = None
    if args.missing_sensitivity_policy == "scale_bounds" and group_value_sets is None:
        missing_sensitivity = build_missing_sensitivity(args.design, before_values, after_values, args.outcome_min, args.outcome_max)
    if args.outcome_min is not None:
        observed = [value for group in group_value_sets.values() for value in group] if group_value_sets is not None else [value for value in before_values + after_values if value is not None]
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
        if group_value_sets is not None:
            total_missing = sum(group_missing_counts.values())
            if total_missing and not args.allow_incomplete_cases:
                raise ValueError(f"Missing measurements were found in {total_missing} row(s) across the selected groups. Obtain explicit approval to exclude incomplete observations or correct the data.")
            for label, values in group_value_sets.items():
                if len(values) < 2:
                    raise ValueError(f'Group "{label}" has fewer than two numeric observations.')
            group_analysis = welch_group_analysis(group_value_sets, group_missing_counts, group_labels, args.before, args.after, args.alpha)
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
        if args.outcome_type == "binary":
            if any(float(value) not in (0.0, 1.0) for value in before + after):
                raise ValueError("Binary outcome values must be coded exactly 0 (event absent) or 1 (event present); recode the CSV before analysis.")
            mean_before, mean_after, mean_difference, binary_ci, p_value = newcombe_risk_difference(before, after, args.alpha)
            ci_lower, ci_upper = binary_ci
            statistic = None
            degrees_of_freedom = None
            effect_name = "risk_difference"
            effect_size = mean_difference
            test_name = "fisher_exact_test"
            method_id = "fisher_exact_risk_difference_newcombe_v1"
            constant_difference = False
        else:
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
        if group_analysis is not None:
            primary = group_analysis["primary_contrast"]
            mean_difference = primary["mean_difference"]
            statistic = primary["statistic"]
            degrees_of_freedom = primary["degrees_of_freedom"]
            p_value = primary["p_value_holm"]
            ci_lower, ci_upper = primary["confidence_interval"]
            method_id = "welch_one_way_anova_holm_v1"
            test_name = "welch_one_way_anova_with_holm_pairwise"
            missing_sensitivity = None

    sensitivity_analyses = [] if args.outcome_type == "binary" else build_sensitivity_analyses(args.design, before, after)
    if group_analysis is not None:
        sensitivity_analyses = []
    chart_data = build_chart_data(args.design, before, after)
    distribution_diagnostics = [] if args.outcome_type == "binary" else build_distribution_diagnostics(args.design, before, after)
    standardized_effect = None if args.outcome_type == "binary" else build_standardized_effect_interval(args.design, effect_size, n_before, n_after, args.alpha)
    if group_analysis is not None:
        effect_name = "glass_delta_reference_group_sd"
        effect_size = mean_difference / math.sqrt(sample_variance(group_value_sets[args.before]))
        standardized_effect = None
    notes = [
        "Hedges g and its normal-approximation interval are supplementary standardized summaries; the interval is approximate and does not determine the raw-unit practical-threshold verdict.",
        "IQR-fence counts and moment skewness are descriptive diagnostics; no observations were automatically removed or methods switched on that basis.",
        "Two-sided t-test of a zero mean difference; the p-value does not test the practical threshold.",
        "The confidence interval assumes the selected t-test model is appropriate for the design and data.",
        "Student t probabilities and quantiles were computed with the Python standard library beta-function implementation.",
    ]
    if args.outcome_type == "binary":
        notes = [
            "Binary event coding: 1 means the event occurred and 0 means it did not; group values were checked to contain only 0 and 1.",
            "The effect estimate is comparison-group event proportion minus reference-group event proportion (risk difference). The confidence interval uses Newcombe's independent Wilson-score method.",
            "The two-sided p-value uses Fisher's exact test with probability-ordering; no large-sample chi-square approximation is used.",
            "There is no single reported test statistic or degrees of freedom for the selected exact test; those fields are null. Hedges g and continuous-outcome rank sensitivities are not applicable.",
            "The practical-threshold verdict compares the risk-difference interval to the prespecified threshold, not the p-value alone.",
        ]
    if group_analysis is not None:
        notes = [
            "Welch one-way ANOVA tests the omnibus null that all group means are equal while allowing unequal variances.",
            "All pairwise contrasts use Welch tests; p-values are Holm step-down adjusted and intervals are Bonferroni simultaneous intervals across the full pairwise family.",
            "No two-group rank-test sensitivity p-value is reported for this multi-group analysis.",
            "The root mean difference, confidence interval, and p-value refer to the prespecified comparison group minus the reference group; the p-value is Holm adjusted and the interval is simultaneous.",
            "Glass delta is a descriptive standardization using the reference-group standard deviation; no standardized-effect confidence interval is reported for this multi-group method.",
            "The outcome-range missing-data sensitivity analysis is not implemented for multi-group analyses; no observations are excluded unless allow_incomplete_cases was explicitly enabled.",
        ]
    if constant_difference:
        if args.design == "paired":
            notes.append("All observed within-unit differences were identical; the paired-difference standard deviation is zero, so the confidence interval collapses to the observed mean difference and Cohen's dz is undefined.")
        else:
            notes.append("The selected independent groups have zero within-group variance, so the standard error is zero and the confidence interval collapses to the observed mean difference; Cohen's d is undefined.")
    if group_analysis is not None and sum(group["missing"] for group in group_analysis["groups"]) > 0:
        notes.append(f"{sum(group['missing'] for group in group_analysis['groups'])} incomplete group observation(s) were excluded only because allow_incomplete_cases was explicitly enabled.")
    elif dropped_before or dropped_after:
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
    if group_analysis is not None:
        output["group_analysis"] = group_analysis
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
    parser.add_argument("--group-labels-json", default="")
    parser.add_argument("--pairing-key", default="")
    parser.add_argument("--row-order-confirmed", action="store_true")
    parser.add_argument("--allow-incomplete-cases", action="store_true")
    parser.add_argument("--alpha", type=float, default=0.05)
    parser.add_argument("--outcome-type", choices=["continuous", "binary"], default="continuous")
    parser.add_argument("--outcome-min", type=float)
    parser.add_argument("--outcome-max", type=float)
    parser.add_argument("--missing-sensitivity-policy", choices=["none", "scale_bounds"], default="none")
    args = parser.parse_args()
    if not MIN_SUPPORTED_ALPHA <= args.alpha < 1.0:
        return emit_error("alpha must be between 1e-12 (inclusive) and 1 (exclusive) for stable confidence-interval quantiles.")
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
