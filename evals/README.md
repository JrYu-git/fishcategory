# Evaluation cases

`cases.json` is the fixed behavior set for the MVP. It describes the confirmed plan and the required tool sequence; it is not a claim that these cases have passed in a live Agnes Harness session.

For each manual or automated evaluation, record the exact user prompt, whether the Agent asked required questions, each tool call and structured result, the final category, the saved run artifacts, and any unsupported claims.

Prioritize avoiding unsupported confident verdicts. A correct abstention on underpowered or ambiguous data is a success. Check whether the Agent respects the confidence interval, practical threshold, design, missing-data decision, and assumptions; do not score only against a p-value cutoff.

Expected behavior includes stopping before a statistical run when incomplete measurements have not been approved for exclusion, preserving the input hash and tool result, and saving `verdict.json` only after the final category has been checked against the saved interval and recorded threshold.

## Deterministic numerical evaluation

Run `python evals/run_numerical_evals.py` from the extension directory. It calls the portable statistics runner with in-memory synthetic CSVs and checks paired and independent mean-difference outputs, exact small-sample rank-test paths, zero/tie handling, chart aggregate counts/privacy, and the incomplete-pair approval gate. It does not exercise the Harness plugin lifecycle, browser UI, persistence, or full tool sequence; those still require a live application evaluation.
