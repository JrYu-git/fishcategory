

import { parseCsvAsync, isMissingValue, yieldForCsvBatch } from './csv.mjs';
import { readJsonArtifact, readJsonArtifactWithBytes, sha256, writeJsonArtifact } from './workspace.mjs';

const LOG_FILE = 'exclusion-log.json';

export async function buildExclusionLog(csvText, { runId, fileSha256, design, beforeColumn, afterColumn, groupLabels = null, dataLayout = 'wide', groupColumn = null, valueColumn = null } = {}) {
  const rows = await parseCsvAsync(csvText);
  if (rows.length < 1) throw new Error('CSV has no header row.');
  const headers = rows[0].map((name) => String(name).trim());
  const beforeIndex = headers.indexOf(beforeColumn);
  const afterIndex = headers.indexOf(afterColumn);
  const groupIndex = headers.indexOf(groupColumn);
  const valueIndex = headers.indexOf(valueColumn);
  if (dataLayout === 'wide' && (beforeIndex < 0 || afterIndex < 0)) throw new Error('The selected measurement columns were not found while building the exclusion log.');
  if (dataLayout === 'long' && (groupIndex < 0 || valueIndex < 0)) throw new Error('The selected long-layout columns were not found while building the exclusion log.');
  const records = [];
  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (row.length !== headers.length) throw new Error(`CSV data record ${index} has a different number of cells than its header.`);
    const missingColumns = [];
    if (dataLayout === 'long') {
      const group = String(row[groupIndex]).trim();
      if (!(groupLabels ?? [beforeColumn, afterColumn]).includes(group)) throw new Error(`Unexpected group label in CSV data record ${index}.`);
      if (isMissingValue(row[valueIndex])) missingColumns.push(group);
    } else {
      if (isMissingValue(row[beforeIndex])) missingColumns.push(beforeColumn);
      if (isMissingValue(row[afterIndex])) missingColumns.push(afterColumn);
    }
    if (missingColumns.length) {
      records.push({
        data_row_number: index,
        missing_columns: missingColumns,
        reason: design === 'paired' ? 'incomplete_pair' : 'missing_measurement',
      });
    }
    const pendingYield = yieldForCsvBatch(index - 1);
    if (pendingYield) await pendingYield;
  }
  return {
    schema_version: 1,
    run_id: runId,
    file_sha256: fileSha256,
    design,
    data_layout: dataLayout,
    group_column: groupColumn,
    value_column: valueColumn,
    before_column: beforeColumn,
    after_column: afterColumn,
    group_labels: groupLabels,
    row_count: rows.length - 1,
    excluded_record_count: records.length,
    records,
  };
}

function expectedBytes(log) {
  return Buffer.from(`${JSON.stringify(log, null, 2)}\n`, 'utf8');
}

export async function saveExclusionLog(runDirectory, log) {
  try {
    await writeJsonArtifact(runDirectory, LOG_FILE, log);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const saved = await readJsonArtifact(runDirectory, LOG_FILE);
    if (JSON.stringify(saved) !== JSON.stringify(log)) throw new Error('A different exclusion log already exists for this run.');
  }
  return {
    file: LOG_FILE,
    sha256: sha256(expectedBytes(log)),
    excludedRecordCount: log.excluded_record_count,
  };
}

export async function readVerifiedExclusionLog(runDirectory, analysis) {
  if (analysis.exclusion_log_file !== LOG_FILE || !/^[0-9a-f]{64}$/u.test(analysis.exclusion_log_sha256 ?? '')) {
    throw new Error('The saved analysis has invalid exclusion-log metadata.');
  }
  const { bytes, value: log } = await readJsonArtifactWithBytes(runDirectory, LOG_FILE);
  if (sha256(bytes) !== analysis.exclusion_log_sha256) throw new Error('The exclusion log changed after analysis.');
  if (
    log.schema_version !== 1 ||
    log.run_id !== analysis.run_id ||
    log.file_sha256 !== analysis.file_sha256 ||
    log.design !== analysis.design ||
    (log.data_layout ?? 'wide') !== (analysis.analysis_request?.data_layout ?? 'wide') ||
    (log.group_column ?? null) !== (analysis.analysis_request?.group_column ?? null) ||
    (log.value_column ?? null) !== (analysis.analysis_request?.value_column ?? null) ||
    JSON.stringify(log.group_labels ?? null) !== JSON.stringify(analysis.analysis_request?.group_labels ?? null) ||
    log.before_column !== analysis.before_column ||
    log.after_column !== analysis.after_column ||
    log.row_count !== analysis.n_rows ||
    !Array.isArray(log.records) ||
    log.excluded_record_count !== log.records.length ||
    log.excluded_record_count !== analysis.excluded_record_count
  ) throw new Error('The exclusion log does not match the saved analysis.');

  const seen = new Set();
  let missingBefore = 0;
  let missingAfter = 0;
  for (let index = 0; index < log.records.length; index += 1) {
    const record = log.records[index];
    if (!record || !Number.isSafeInteger(record.data_row_number) || record.data_row_number < 1 || record.data_row_number > log.row_count) {
      throw new Error('The exclusion log contains an invalid data-row number.');
    }
    if (seen.has(record.data_row_number)) throw new Error('The exclusion log contains a duplicate data-row number.');
    seen.add(record.data_row_number);
    if (!Array.isArray(record.missing_columns) || record.missing_columns.length < 1 || record.missing_columns.length > 2 || new Set(record.missing_columns).size !== record.missing_columns.length) {
      throw new Error('The exclusion log contains an invalid missing-column list.');
    }
    const allowedMissingLabels = analysis.analysis_request?.group_labels ?? [analysis.before_column, analysis.after_column];
    if (record.missing_columns.some((name) => !allowedMissingLabels.includes(name))) {
      throw new Error('The exclusion log names an unexpected measurement column.');
    }
    const expectedReason = analysis.design === 'paired' ? 'incomplete_pair' : 'missing_measurement';
    if (record.reason !== expectedReason) throw new Error('The exclusion log contains an unsupported exclusion reason.');
    if (record.missing_columns.includes(analysis.before_column)) missingBefore += 1;
    if (record.missing_columns.includes(analysis.after_column)) missingAfter += 1;
    const pendingYield = yieldForCsvBatch(index);
    if (pendingYield) await pendingYield;
  }
  if (missingBefore !== analysis.missing_before || missingAfter !== analysis.missing_after) {
    throw new Error('The exclusion log missing-value counts do not match the analysis.');
  }
  if (analysis.design === 'paired' && log.excluded_record_count !== analysis.dropped_incomplete_pairs) {
    throw new Error('The exclusion log does not match the number of dropped pairs.');
  }
  return log;
}
