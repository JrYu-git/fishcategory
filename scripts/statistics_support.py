"""Shared, deterministic sensitivity tests and aggregate chart summaries."""

import math
from statistics import NormalDist


def _average_ranks(values):
    ordered = sorted(enumerate(values), key=lambda item: item[1])
    ranks = [0.0] * len(values)
    tie_sizes = []
    start = 0
    while start < len(ordered):
        end = start + 1
        while end < len(ordered) and ordered[end][1] == ordered[start][1]:
            end += 1
        rank = ((start + 1) + end) / 2.0
        tie_sizes.append(end - start)
        for position in range(start, end):
            ranks[ordered[position][0]] = rank
        start = end
    return ranks, tie_sizes


def _rank_twice(value):
    return int(round(value * 2.0))


def _normal_two_sided_p(z):
    return min(1.0, max(0.0, math.erfc(abs(z) / math.sqrt(2.0))))


def _signed_rank_test(differences):
    nonzero = [value for value in differences if value != 0.0]
    zero_count = len(differences) - len(nonzero)
    if not nonzero:
        return {
            "method_id": "wilcoxon_signed_rank_v1",
            "label": "Wilcoxon 符号秩检验",
            "test": "wilcoxon_signed_rank",
            "statistic_name": "min(W+, W−)",
            "statistic": None,
            "p_value": None,
            "p_value_method": "not_computable_no_nonzero_differences",
            "n_used": 0,
            "effect_size_name": "matched_rank_biserial_correlation",
            "effect_size": None,
            "notes": ["所有配对差值均为零；符号秩检验没有可用的非零差值。"],
        }

    ranks, tie_sizes = _average_ranks([abs(value) for value in nonzero])
    positive_rank_sum = math.fsum(rank for rank, value in zip(ranks, nonzero) if value > 0.0)
    total_rank = math.fsum(ranks)
    negative_rank_sum = total_rank - positive_rank_sum
    rank_biserial = (positive_rank_sum - negative_rank_sum) / total_rank if total_rank else None

    if len(nonzero) <= 20:
        observed_twice = sum(_rank_twice(rank) for rank, value in zip(ranks, nonzero) if value > 0.0)
        rank_twice = [_rank_twice(rank) for rank in ranks]
        total_twice = sum(rank_twice)
        distribution = {0: 1}
        for rank in rank_twice:
            updated = dict(distribution)
            for total, count in distribution.items():
                updated[total + rank] = updated.get(total + rank, 0) + count
            distribution = updated
        observed_distance = abs(2 * observed_twice - total_twice)
        extreme = sum(
            count for total, count in distribution.items()
            if abs(2 * total - total_twice) >= observed_distance
        )
        p_value = extreme / float(2 ** len(nonzero))
        p_method = "exact_conditional_sign_permutation"
    else:
        variance = math.fsum(rank * rank for rank in ranks) / 4.0
        if variance <= 0.0:
            p_value = None
            p_method = "not_computable_zero_rank_variance"
        else:
            distance = abs(positive_rank_sum - total_rank / 2.0)
            corrected = max(0.0, distance - 0.5)
            p_value = _normal_two_sided_p(corrected / math.sqrt(variance))
            p_method = "normal_approximation_continuity_corrected_tie_aware"

    notes = ["检验配对差值分布是否以零为中心对称；它不检验均值差的实际意义阈值。"]
    if zero_count:
        notes.append(f"按 Wilcox 约定剔除 {zero_count} 个零差值。")
    if any(size > 1 for size in tie_sizes):
        notes.append("绝对差值并列时使用平均秩。")
    if p_method.startswith("normal_approximation"):
        notes.append("样本较大时使用带连续性校正的正态近似；仍应结合样本量谨慎解释。")

    return {
        "method_id": "wilcoxon_signed_rank_v1",
        "label": "Wilcoxon 符号秩检验",
        "test": "wilcoxon_signed_rank",
        "statistic_name": "min(W+, W−)",
        "statistic": min(positive_rank_sum, negative_rank_sum),
        "p_value": p_value,
        "p_value_method": p_method,
        "n_used": len(nonzero),
        "effect_size_name": "matched_rank_biserial_correlation",
        "effect_size": rank_biserial,
        "notes": notes,
    }


def _sign_test(differences):
    positive = sum(value > 0.0 for value in differences)
    negative = sum(value < 0.0 for value in differences)
    zero_count = len(differences) - positive - negative
    n = positive + negative
    if n == 0:
        p_value = None
        p_method = "not_computable_no_nonzero_differences"
    elif n <= 50:
        tail = min(positive, negative)
        lower_tail = sum(math.comb(n, count) for count in range(tail + 1))
        p_value = min(1.0, 2.0 * lower_tail / float(2 ** n))
        p_method = "exact_binomial"
    else:
        distance = max(0.0, abs(positive - n / 2.0) - 0.5)
        p_value = _normal_two_sided_p(distance / math.sqrt(n / 4.0))
        p_method = "normal_approximation_continuity_corrected"

    notes = ["检验非零配对差值的正负方向是否各占一半；零差值不计入分母。", "该检验不检验均值差的实际意义阈值。"]
    if zero_count:
        notes.append(f"有 {zero_count} 个零差值，按符号检验约定不计入方向计数。")
    if p_method.startswith("normal_approximation"):
        notes.append("样本较大时使用带连续性校正的正态近似。")
    return {
        "method_id": "paired_sign_test_v1",
        "label": "配对符号检验",
        "test": "paired_sign_test",
        "statistic_name": "正向差值数",
        "statistic": positive if n else None,
        "p_value": p_value,
        "p_value_method": p_method,
        "n_used": n,
        "effect_size_name": "paired_direction_balance",
        "effect_size": (positive - negative) / n if n else None,
        "notes": notes,
    }


def _mann_whitney_test(before, after):
    n_before, n_after = len(before), len(after)
    pooled_ranks, tie_sizes = _average_ranks(before + after)
    after_rank_sum = math.fsum(pooled_ranks[n_before:])
    u_after = after_rank_sum - n_after * (n_after + 1) / 2.0
    product = n_before * n_after
    rank_biserial = 2.0 * u_after / product - 1.0
    total = n_before + n_after
    combination_count = math.comb(total, n_after)

    if total <= 30 and combination_count <= 200_000:
        ranks_twice = [_rank_twice(rank) for rank in pooled_ranks]
        observed_twice = _rank_twice(u_after)
        target_size = n_after
        distribution = [dict() for _ in range(target_size + 1)]
        distribution[0][0] = 1
        seen = 0
        for rank in ranks_twice:
            seen += 1
            for selected in range(min(target_size, seen), 0, -1):
                prior = distribution[selected - 1]
                current = distribution[selected]
                for rank_sum, count in list(prior.items()):
                    new_sum = rank_sum + rank
                    current[new_sum] = current.get(new_sum, 0) + count
        expected_twice = product
        observed_distance = abs(observed_twice - expected_twice)
        extreme = 0
        for rank_sum, count in distribution[target_size].items():
            candidate_u_twice = rank_sum - target_size * (target_size + 1)
            if abs(candidate_u_twice - expected_twice) >= observed_distance:
                extreme += count
        p_value = extreme / float(combination_count)
        p_method = "exact_permutation_tie_aware"
    else:
        tie_term = sum(size ** 3 - size for size in tie_sizes)
        variance = product / 12.0 * (total + 1 - tie_term / (total * (total - 1)))
        if variance <= 0.0:
            p_value = 1.0
            p_method = "degenerate_all_tied"
        else:
            distance = max(0.0, abs(u_after - product / 2.0) - 0.5)
            p_value = _normal_two_sided_p(distance / math.sqrt(variance))
            p_method = "normal_approximation_continuity_corrected_tie_aware"

    notes = ["检验两组分布是否相同；只有在额外位置/形状假设下，才能将其解释为位置差异。", "该秩检验不检验均值差的实际意义阈值。"]
    if any(size > 1 for size in tie_sizes):
        notes.append("并列观测采用平均秩；正态近似使用并列校正。")
    if p_method.startswith("exact_permutation"):
        notes.append("在组别标签可交换的零假设下，对合并秩进行穷举条件置换。")
    elif p_method.startswith("normal_approximation"):
        notes.append("样本较大时使用并列校正及连续性校正的正态近似。")

    return {
        "method_id": "mann_whitney_u_v1",
        "label": "Mann–Whitney U 检验",
        "test": "mann_whitney_u",
        "statistic_name": "U_after",
        "statistic": u_after,
        "p_value": p_value,
        "p_value_method": p_method,
        "n_used": total,
        "effect_size_name": "rank_biserial_after_vs_before",
        "effect_size": rank_biserial,
        "notes": notes,
    }


def _quantile(values, probability):
    ordered = sorted(values)
    index = (len(ordered) - 1) * probability
    lower = int(math.floor(index))
    upper = int(math.ceil(index))
    fraction = index - lower
    return ordered[lower] * (1.0 - fraction) + ordered[upper] * fraction


def _summary(values, key):
    return {
        "series_id": key,
        "n": len(values),
        "q1": _quantile(values, 0.25),
        "median": _quantile(values, 0.5),
        "q3": _quantile(values, 0.75),
    }


def _histogram(series):
    all_values = [value for _, values in series for value in values]
    minimum, maximum = min(all_values), max(all_values)
    span = maximum - minimum
    padding = span * 0.05 if span > 0.0 else max(abs(minimum) * 0.05, 0.5)
    low, high = minimum - padding, maximum + padding
    bin_count = max(2, min(20, int(math.ceil(math.log2(max(len(all_values), 2)) + 1))))
    width = (high - low) / bin_count
    edges = [low + width * index for index in range(bin_count)] + [high]
    output_series = []
    for series_id, values in series:
        counts = [0] * bin_count
        for value in values:
            index = min(bin_count - 1, max(0, int((value - low) / width)))
            counts[index] += 1
        output_series.append({"series_id": series_id, "n": len(values), "counts": counts})
    return {"edges": edges, "series": output_series}


def build_sensitivity_analyses(design, before, after):
    if design == "paired":
        differences = [right - left for left, right in zip(before, after)]
        return [_signed_rank_test(differences), _sign_test(differences)]
    return [_mann_whitney_test(before, after)]


def build_chart_data(design, before, after):
    summaries = [_summary(before, "before"), _summary(after, "after")]
    if design == "paired":
        differences = [right - left for left, right in zip(before, after)]
        summaries.append(_summary(differences, "difference"))
        histogram = _histogram([("difference", differences)])
    else:
        histogram = _histogram([("before", before), ("after", after)])
    return {
        "quantile_method": "linear_interpolation_r7",
        "series_summaries": summaries,
        "histogram": histogram,
    }


def build_distribution_diagnostics(design, before, after):
    series = [("before", before), ("after", after)]
    if design == "paired":
        series.append(("difference", [right - left for left, right in zip(before, after)]))
    output = []
    for series_id, values in series:
        q1, q3 = _quantile(values, 0.25), _quantile(values, 0.75)
        iqr = q3 - q1
        lower, upper = q1 - 1.5 * iqr, q3 + 1.5 * iqr
        center = math.fsum(values) / len(values)
        variance = math.fsum((value - center) ** 2 for value in values) / len(values)
        skewness = None
        if variance > 0.0:
            skewness = (math.fsum((value - center) ** 3 for value in values) / len(values)) / (variance ** 1.5)
        output.append({
            "series_id": series_id,
            "n": len(values),
            "minimum": min(values),
            "maximum": max(values),
            "iqr_lower_fence": lower,
            "iqr_upper_fence": upper,
            "outlier_count": sum(value < lower or value > upper for value in values),
            "moment_skewness": skewness,
        })
    return output


def build_standardized_effect_interval(design, effect_size, n_before, n_after, alpha):
    if effect_size is None or not math.isfinite(effect_size):
        return {"hedges_g": None, "confidence_interval": [None, None], "method": "undefined_zero_standardizer"}
    degrees_of_freedom = n_before - 1 if design == "paired" else n_before + n_after - 2
    if degrees_of_freedom <= 1:
        return {"hedges_g": None, "confidence_interval": [None, None], "method": "not_estimable_small_df"}
    correction = math.exp(
        math.lgamma(degrees_of_freedom / 2.0)
        - 0.5 * math.log(degrees_of_freedom / 2.0)
        - math.lgamma((degrees_of_freedom - 1.0) / 2.0)
    )
    g = correction * effect_size
    variance_d = (
        1.0 / n_before + effect_size ** 2 / (2.0 * degrees_of_freedom)
        if design == "paired"
        else (n_before + n_after) / (n_before * n_after) + effect_size ** 2 / (2.0 * degrees_of_freedom)
    )
    standard_error = correction * math.sqrt(variance_d)
    critical = NormalDist().inv_cdf(1.0 - alpha / 2.0)
    return {
        "hedges_g": g,
        "confidence_interval": [g - critical * standard_error, g + critical * standard_error],
        "method": "hedges_g_normal_approximation",
    }


def build_missing_sensitivity(design, before_values, after_values, scale_minimum, scale_maximum):
    """Worst/best possible mean difference if every missing value lies in the declared scale."""
    if design == "paired":
        if len(before_values) != len(after_values):
            raise ValueError("Paired missing-sensitivity arrays must have the same length.")
        total = len(before_values)
        lower = math.fsum(
            (right if right is not None else scale_minimum) -
            (left if left is not None else scale_maximum)
            for left, right in zip(before_values, after_values)
        ) / total
        upper = math.fsum(
            (right if right is not None else scale_maximum) -
            (left if left is not None else scale_minimum)
            for left, right in zip(before_values, after_values)
        ) / total
    else:
        before_count, after_count = len(before_values), len(after_values)
        if min(before_count, after_count) < 2:
            raise ValueError("Each group needs at least two planned observation rows for missing sensitivity.")
        before_low = math.fsum(value if value is not None else scale_minimum for value in before_values) / before_count
        before_high = math.fsum(value if value is not None else scale_maximum for value in before_values) / before_count
        after_low = math.fsum(value if value is not None else scale_minimum for value in after_values) / after_count
        after_high = math.fsum(value if value is not None else scale_maximum for value in after_values) / after_count
        lower, upper = after_low - before_high, after_high - before_low
    return {
        "method_id": "outcome_range_worst_case_mean_bounds_v1",
        "lower_bound": lower,
        "upper_bound": upper,
        "missing_measurement_count": sum(value is None for value in before_values) + sum(value is None for value in after_values),
        "scale_minimum": scale_minimum,
        "scale_maximum": scale_maximum,
        "interpretation": "Deterministic worst/best-case mean bounds under the declared outcome range; not a confidence interval and not an imputation.",
    }
