#!/usr/bin/env python3
"""Run primary t-tests plus design-matched rank-based sensitivity checks."""

import argparse
import io
import json
import math
import os
import sys
import warnings
from statistics import NormalDist

import numpy as np
import pandas as pd
import scipy
from scipy import stats

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from statistics_support import build_chart_data, build_sensitivity_analyses, build_distribution_diagnostics, build_standardized_effect_interval, build_missing_sensitivity


VERSION = "0.4.0"
MAX_CSV_ROWS = 250_000
MAX_CSV_COLUMNS = 512
MAX_CSV_CELLS = 2_000_000
MAX_CSV_BYTES = 25 * 1024 * 1024
MIN_SUPPORTED_ALPHA = 1e-12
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


def holm_adjust(p_values):
    order = np.argsort(p_values)
    adjusted = np.ones(len(p_values), dtype=float)
    running = 0.0
    for rank, index in enumerate(order):
        running = max(running, (len(p_values) - rank) * float(p_values[index]))
        adjusted[index] = min(1.0, running)
    return adjusted.tolist()


def welch_pair(left, right, alpha):
    n_left, n_right = len(left), len(right)
    mean_difference = float(np.mean(right) - np.mean(left))
    var_left, var_right = float(np.var(left, ddof=1)), float(np.var(right, ddof=1))
    if var_left <= 0 or var_right <= 0:
        raise ValueError("Welch multi-group analysis requires non-zero within-group variance in every group; inspect the data or use a design-appropriate method.")
    variance = var_left / n_left + var_right / n_right
    se = math.sqrt(variance)
    df = variance**2 / ((var_left / n_left) ** 2 / (n_left - 1) + (var_right / n_right) ** 2 / (n_right - 1))
    statistic = mean_difference / se
    p_value = float(stats.t.sf(abs(statistic), df) * 2)
    critical = float(stats.t.ppf(1 - alpha / 2, df))
    return {"mean_difference": mean_difference, "statistic": statistic, "degrees_of_freedom": float(df), "p_value": p_value, "confidence_interval": [mean_difference - critical * se, mean_difference + critical * se]}


def welch_group_analysis(group_values, labels, reference, comparison, alpha):
    summaries = []
    for label in labels:
        values = group_values[label]
        summaries.append({"label": label, "n": len(values), "missing": group_values[f"{label}__missing"], "mean": float(np.mean(values)), "standard_deviation": float(np.std(values, ddof=1))})
    variances = [float(np.var(group_values[label], ddof=1)) for label in labels]
    if any(variance <= 0 for variance in variances):
        raise ValueError("Welch multi-group analysis requires non-zero within-group variance in every group; inspect the data or use a design-appropriate method.")
    weights = [len(group_values[label]) / variance for label, variance in zip(labels, variances)]
    total_weight = sum(weights)
    weighted_mean = sum(weight * float(np.mean(group_values[label])) for weight, label in zip(weights, labels)) / total_weight
    k = len(labels)
    correction = sum((1 - weight / total_weight) ** 2 / (len(group_values[label]) - 1) for weight, label in zip(weights, labels))
    numerator = sum(weight * (float(np.mean(group_values[label])) - weighted_mean) ** 2 for weight, label in zip(weights, labels)) / (k - 1)
    denominator = 1 + (2 * (k - 2) / (k * k - 1)) * correction
    f_statistic = numerator / denominator
    df_denominator = (k * k - 1) / (3 * correction)
    p_omnibus = float(stats.f.sf(f_statistic, k - 1, df_denominator))
    pairs = []
    for i, left_label in enumerate(labels):
        for right_label in labels[i + 1:]:
            result = welch_pair(group_values[left_label], group_values[right_label], alpha / (len(labels) * (len(labels) - 1) / 2))
            pairs.append({"group_1": left_label, "group_2": right_label, **result, "p_value_holm": None})
    adjusted = holm_adjust([item["p_value"] for item in pairs])
    for item, p_adjusted in zip(pairs, adjusted):
        item["p_value_holm"] = p_adjusted
    primary = welch_pair(group_values[reference], group_values[comparison], alpha / (len(labels) * (len(labels) - 1) / 2))
    primary_raw_index = next(i for i, item in enumerate(pairs) if {item["group_1"], item["group_2"]} == {reference, comparison})
    if pairs[primary_raw_index]["group_1"] != reference:
        primary["mean_difference"] *= -1
        primary["statistic"] *= -1
        primary["confidence_interval"] = [-primary["confidence_interval"][1], -primary["confidence_interval"][0]]
    return {
        "method_id": "welch_one_way_anova_holm_v1",
        "omnibus": {"test": "welch_one_way_anova", "statistic": f_statistic, "df_numerator": k - 1, "df_denominator": df_denominator, "p_value": p_omnibus},
        "groups": summaries,
        "pairwise_comparisons": pairs,
        "primary_contrast": {"reference_group": reference, "comparison_group": comparison, **primary, "p_value_holm": adjusted[primary_raw_index]},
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
    log_probabilities = []
    for value in range(minimum, maximum + 1):
        log_probabilities.append(
            log_choose(total_success, value)
            + log_choose(total_n - total_success, n_comparison - value)
            - denominator
        )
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
        if args.csv == "-":
            csv_bytes = sys.stdin.buffer.read(MAX_CSV_BYTES + 1)
        else:
            with open(args.csv, "rb") as csv_file:
                csv_bytes = csv_file.read(MAX_CSV_BYTES + 1)
        if len(csv_bytes) > MAX_CSV_BYTES:
            raise ValueError("CSV files must be no larger than 25 MB.")
        frame = pd.read_csv(
            io.BytesIO(csv_bytes),
            dtype=str,
            keep_default_na=False,
            encoding="utf-8-sig",
            on_bad_lines="error",
            skip_blank_lines=True,
            nrows=MAX_CSV_ROWS + 1,
        )
        if len(frame) > MAX_CSV_ROWS:
            raise ValueError(f"CSV exceeds the {MAX_CSV_ROWS:,} data-row limit.")
        if len(frame.columns) > MAX_CSV_COLUMNS:
            raise ValueError(f"CSV exceeds the supported {MAX_CSV_COLUMNS:,}-column limit.")
        if (len(frame) + 1) * len(frame.columns) > MAX_CSV_CELLS:
            raise ValueError(f"CSV exceeds the supported {MAX_CSV_CELLS:,}-cell limit.")
        frame.columns = [str(name).strip() for name in frame.columns]
        if frame.empty and len(frame.columns) == 0:
            raise ValueError("CSV has no header or data rows.")
        if args.data_layout == "wide" and args.before not in frame.columns:
            raise ValueError(f'Column "{args.before}" was not found.')
        if args.data_layout == "wide" and args.after not in frame.columns:
            raise ValueError(f'Column "{args.after}" was not found.')
        if args.before == args.after:
            raise ValueError("Before and after columns must be different.")
        if args.outcome_type == "binary" and args.design != "independent":
            raise ValueError("Binary outcomes currently require two independent groups; paired binary data require a dedicated McNemar analysis and are not supported.")
        if args.outcome_type == "binary" and args.missing_sensitivity_policy != "none":
            raise ValueError("Binary outcomes do not support continuous-scale missing-data sensitivity bounds.")
        if args.outcome_type == "binary" and args.outcome_min is not None:
            raise ValueError("Binary outcomes do not accept continuous-scale outcome bounds.")
        group_analysis = None
        group_value_sets = None
        group_missing_counts = None
        group_labels = json.loads(args.group_labels_json) if args.group_labels_json else None
        if group_labels is not None:
            if args.data_layout != "long" or args.design != "independent" or not isinstance(group_labels, list) or not 3 <= len(group_labels) <= 8 or any(not isinstance(label, str) or not label.strip() for label in group_labels) or len(set(group_labels)) != len(group_labels) or args.before not in group_labels or args.after not in group_labels:
                raise ValueError("Multi-group analysis requires 3–8 unique exact labels, long independent layout, and reference/comparison labels included in group_labels.")
            if args.outcome_type == "binary":
                raise ValueError("Binary outcomes currently support exactly two independent groups; multi-group binary analysis is not supported.")
            if args.missing_sensitivity_policy == "scale_bounds":
                raise ValueError("Outcome-range missing-data sensitivity is not implemented for multi-group analyses; use the prespecified complete-case policy without that sensitivity or wait for a supported multi-group method.")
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
            selected_labels = group_labels if group_labels is not None else [args.before, args.after]
            valid = labels.isin(selected_labels)
            if not bool(valid.all()):
                raise ValueError("Long-layout group values must match exactly the selected group_labels.")
            if group_labels is not None:
                group_value_sets, group_missing_counts = {}, {}
                for label in group_labels:
                    values, missing = parse_numeric_column(frame.loc[labels == label], args.value_column)
                    group_value_sets[label] = values[~missing].tolist()
                    group_missing_counts[label] = int(missing.sum())
                before_values, missing_before_mask = parse_numeric_column(frame.loc[labels == args.before], args.value_column)
                after_values, missing_after_mask = parse_numeric_column(frame.loc[labels == args.after], args.value_column)
            else:
                before_values, missing_before_mask = parse_numeric_column(frame.loc[labels == args.before], args.value_column)
                after_values, missing_after_mask = parse_numeric_column(frame.loc[labels == args.after], args.value_column)
        else:
            before_values, missing_before_mask = parse_numeric_column(frame, args.before)
            after_values, missing_after_mask = parse_numeric_column(frame, args.after)
        missing_before = int(missing_before_mask.sum())
        missing_after = int(missing_after_mask.sum())
        missing_sensitivity = None
        if args.missing_sensitivity_policy == "scale_bounds" and group_value_sets is None:
            before_for_bounds = [None if missing else float(value) for value, missing in zip(before_values, missing_before_mask)]
            after_for_bounds = [None if missing else float(value) for value, missing in zip(after_values, missing_after_mask)]
            missing_sensitivity = build_missing_sensitivity(args.design, before_for_bounds, after_for_bounds, args.outcome_min, args.outcome_max)
        if args.outcome_min is not None:
            observed = np.concatenate([np.asarray([value for group in group_value_sets.values() for value in group])] if group_value_sets is not None else [before_values[~missing_before_mask], after_values[~missing_after_mask]])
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
            if group_value_sets is not None:
                total_missing = sum(group_missing_counts.values())
                if total_missing and not args.allow_incomplete_cases:
                    raise ValueError(f"Missing measurements were found in {total_missing} row(s) across the selected groups. Obtain explicit approval to exclude incomplete observations or correct the data.")
                for label, values in group_value_sets.items():
                    if len(values) < 2:
                        raise ValueError(f'Group "{label}" has fewer than two numeric observations.')
                group_value_sets.update({f"{label}__missing": count for label, count in group_missing_counts.items()})
                group_analysis = welch_group_analysis(group_value_sets, group_labels, args.before, args.after, args.alpha)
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
            if args.outcome_type == "binary":
                if any(float(value) not in (0.0, 1.0) for value in np.concatenate([x, y])):
                    raise ValueError("Binary outcome values must be coded exactly 0 (event absent) or 1 (event present); recode the CSV before analysis.")
                mean_before, mean_after, mean_diff, binary_ci, p_value = newcombe_risk_difference(x.tolist(), y.tolist(), args.alpha)
                ci_lower, ci_upper = binary_ci
                statistic = None
                degrees_of_freedom = None
                effect_name = "risk_difference"
                effect_size = mean_diff
                test_name = "fisher_exact_test"
                method_id = "fisher_exact_risk_difference_newcombe_v1"
                constant_difference = False
            else:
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
            if group_analysis is not None:
                primary = group_analysis["primary_contrast"]
                mean_diff = primary["mean_difference"]
                statistic = primary["statistic"]
                degrees_of_freedom = primary["degrees_of_freedom"]
                p_value = primary["p_value_holm"]
                ci_lower, ci_upper = primary["confidence_interval"]
                method_id = "welch_one_way_anova_holm_v1"
                test_name = "welch_one_way_anova_with_holm_pairwise"
                missing_sensitivity = None

        sensitivity_analyses = [] if args.outcome_type == "binary" else build_sensitivity_analyses(args.design, [float(value) for value in x], [float(value) for value in y])
        if group_analysis is not None:
            sensitivity_analyses = []
        chart_data = build_chart_data(args.design, [float(value) for value in x], [float(value) for value in y])
        distribution_diagnostics = [] if args.outcome_type == "binary" else build_distribution_diagnostics(args.design, [float(value) for value in x], [float(value) for value in y])
        standardized_effect = None if args.outcome_type == "binary" else build_standardized_effect_interval(args.design, effect_size, int(n_before), int(n_after), args.alpha)
        if group_analysis is not None:
            effect_name = "glass_delta_reference_group_sd"
            effect_size = mean_diff / math.sqrt(float(np.var(group_value_sets[args.before], ddof=1)))
            standardized_effect = None
        notes = [
            "Hedges g and its normal-approximation interval are supplementary standardized summaries; the interval is approximate and does not determine the raw-unit practical-threshold verdict.",
            "IQR-fence counts and moment skewness are descriptive diagnostics; no observations were automatically removed or methods switched on that basis.",
            "Two-sided t-test of a zero mean difference; the p-value does not test the practical threshold.",
            "The confidence interval assumes the selected t-test model is appropriate for the design and data.",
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
        if group_analysis is not None and sum(group['missing'] for group in group_analysis['groups']) > 0:
            notes.append(f"{sum(group['missing'] for group in group_analysis['groups'])} incomplete group observation(s) were excluded only because allow_incomplete_cases was explicitly enabled.")
        elif dropped_before or dropped_after:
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
        if group_analysis is not None:
            output["group_analysis"] = group_analysis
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
    parser.add_argument("--group-labels-json", default="")
    parser.add_argument("--pairing-key", default="", help="Unique ID column for explicitly matched observations")
    parser.add_argument("--row-order-confirmed", action="store_true", help="Use row order only when the user explicitly confirmed it identifies matching units")
    parser.add_argument("--allow-incomplete-cases", action="store_true", help="Exclude incomplete observations only after explicit user approval")
    parser.add_argument("--alpha", type=float, default=0.05)
    parser.add_argument("--outcome-type", choices=["continuous", "binary"], default="continuous")
    parser.add_argument("--outcome-min", type=float)
    parser.add_argument("--outcome-max", type=float)
    parser.add_argument("--missing-sensitivity-policy", choices=["none", "scale_bounds"], default="none")
    args = parser.parse_args()

    if not MIN_SUPPORTED_ALPHA <= args.alpha < 1:
        return emit_error("alpha must be between 1e-12 (inclusive) and 1 (exclusive) for stable confidence-interval quantiles.")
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
