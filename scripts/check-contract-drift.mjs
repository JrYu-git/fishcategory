import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
let passed = 0;

async function readText(relativePath) {
  return readFile(path.join(pluginRoot, relativePath), "utf8");
}

async function readJson(relativePath) {
  return JSON.parse(await readText(relativePath));
}

function check(condition, label, detail = "") {
  if (condition) {
    passed += 1;
  } else {
    failures.push(detail ? label + ": " + detail : label);
  }
}

function sorted(values) {
  return [...values].sort((a, b) => a.localeCompare(b));
}

function checkSet(label, expected, actual) {
  const expectedSorted = sorted(expected);
  const actualSorted = sorted(actual);
  const missing = expectedSorted.filter((value) => !actualSorted.includes(value));
  const extra = actualSorted.filter((value) => !expectedSorted.includes(value));
  check(missing.length === 0 && extra.length === 0, label,
    "missing=[" + missing.join(", ") + "], extra=[" + extra.join(", ") + "]");
}

function enumValues(schema, propertyPath) {
  let value = schema;
  for (const key of propertyPath) value = value?.[key];
  return Array.isArray(value) ? value : [];
}

const [register, resultSchema] = await Promise.all([
  readJson("docs/rule-register.json"),
  readJson("schemas/analysis-result.schema.json"),
]);

const rules = register.rules ?? [];
const duplicateRuleIds = rules.map((rule) => rule.id).filter((id, index, ids) => ids.indexOf(id) !== index);
check(duplicateRuleIds.length === 0, "Rule register IDs are unique", duplicateRuleIds.join(", "));

const supportedCategories = new Set(["primary", "sensitivity", "missing_sensitivity", "transformation"]);
for (const rule of rules) {
  if (!supportedCategories.has(rule.category)) continue;
  check(typeof rule.method_id === "string" && rule.method_id.length > 0,
    "Categorized rule has method_id", rule.id);
  check(rule.id === rule.method_id || rule.category === "sensitivity",
    "Method rule ID matches method_id", rule.id + " -> " + rule.method_id);
}

function ruleMethods(category) {
  return rules.filter((rule) => rule.category === category).map((rule) => rule.method_id);
}

const primary = enumValues(resultSchema, ["properties", "method_id", "enum"]);
const sensitivity = enumValues(resultSchema, ["properties", "sensitivity_analyses", "items", "properties", "method_id", "enum"]);
const missingMethod = resultSchema.properties?.missing_sensitivity?.properties?.method_id?.const;
const conditionalPrimary = (resultSchema.allOf ?? [])
  .map((item) => item.if?.properties?.method_id?.const)
  .filter(Boolean);

checkSet("Primary methods match the rule register", ruleMethods("primary"), primary);
checkSet("Sensitivity methods match the rule register", ruleMethods("sensitivity"), sensitivity);
checkSet("Primary methods have result-schema conditionals", primary, conditionalPrimary);
checkSet("Missing-data sensitivity method matches the rule register",
  ruleMethods("missing_sensitivity"), missingMethod ? [missingMethod] : []);

const missingSchema = resultSchema.properties?.missing_sensitivity;
const expectedMissingFields = [
  "method_id", "lower_bound", "upper_bound", "missing_measurement_count",
  "scale_minimum", "scale_maximum", "interpretation",
];
checkSet("Missing-data schema fields match the runtime contract",
  expectedMissingFields, missingSchema?.required ?? []);
check(missingSchema?.additionalProperties === false,
  "Missing-data schema rejects undeclared fields");
check(
  missingSchema?.properties?.interpretation?.const ===
    "Deterministic worst/best-case mean bounds under the declared outcome range; not a confidence interval and not an imputation.",
  "Missing-data interpretation is fixed and explicit",
);

const runnerFiles = await Promise.all([
  readText("scripts/run_stats.py"),
  readText("scripts/run_stats_portable.py"),
]);
const validator = await readText("plugin/lib/analysis-result.mjs");
const support = await readText("scripts/statistics_support.py");
const transform = await readText("plugin/tools/normalize_controlled_prepost.mjs");

for (const methodId of primary) {
  check(runnerFiles.every((source) => source.includes(methodId)),
    "Primary method is present in both statistic runners", methodId);
  check(validator.includes(methodId), "Primary method is accepted by result validator", methodId);
}
for (const methodId of sensitivity) {
  check(support.includes(methodId), "Sensitivity method is implemented in statistics support", methodId);
  check(validator.includes(methodId), "Sensitivity method is accepted by result validator", methodId);
}
if (missingMethod) {
  check(support.includes(missingMethod), "Missing-data sensitivity is implemented", missingMethod);
  check(validator.includes(missingMethod), "Missing-data sensitivity is validated", missingMethod);
}

const implementedTransformations = [...transform.matchAll(/method_id\s*:\s*["']([^"']+)["']/g)]
  .map((match) => match[1]);
checkSet("Transformation methods match the rule register",
  ruleMethods("transformation"), implementedTransformations);

if (failures.length) {
  console.error("契约一致性检查失败（" + failures.length + " 项）：");
  for (const failure of failures) console.error(" - " + failure);
  process.exitCode = 1;
} else {
  console.log("契约一致性检查通过：" + passed + " 项静态检查。");
  console.log("检查范围：统计方法登记、结果 schema、runner、结果校验器、缺失数据边界和转换规则。");
  console.log("此检查不能判断统计方法是否适合某项研究，也不能核验自然语言说明的科学正确性。");
}
