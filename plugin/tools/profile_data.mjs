import { basename } from 'node:path';
import { rm } from 'node:fs/promises';
import { classifyCell, isMissingValue, parseCsv } from '../lib/csv.mjs';
import {
  createRunDirectory,
  MAX_CSV_ROWS,
  readUtf8File,
  resolveWorkspaceCsv,
  sha256,
  writeJsonArtifact,
} from '../lib/workspace.mjs';

function validateProfileArgs(args) {
  if (!args || typeof args !== 'object') throw new TypeError('Tool arguments must be an object.');
  for (const field of ['file_path', 'before_column', 'after_column']) {
    if (typeof args[field] !== 'string' || args[field].trim() === '') {
      throw new Error(`${field} must be a non-empty string.`);
    }
  }
  if (args.before_column === args.after_column) throw new Error('before_column and after_column must be different.');
  if (!['paired', 'independent'].includes(args.design)) throw new Error('design must be paired or independent.');
  if (typeof args.pairing_key !== 'string') throw new Error('pairing_key must be a string; use an empty string when no ID column is used.');
  if (typeof args.row_order_confirmed !== 'boolean') throw new Error('row_order_confirmed must be true or false.');
  if (args.design === 'paired') {
    if (args.pairing_key.trim() && args.row_order_confirmed) {
      throw new Error('Choose either a pairing ID column or confirmed row-order pairing, not both.');
    }
    if (!args.pairing_key.trim() && !args.row_order_confirmed) {
      throw new Error('Paired data requires a pairing_key or explicit user confirmation that row order identifies the same units.');
    }
  } else if (args.pairing_key.trim() || args.row_order_confirmed) {
    throw new Error('Independent samples must use an empty pairing_key and row_order_confirmed=false.');
  }
}

function summarizeColumn(name, index, dataRows) {
  let numericCount = 0;
  let missingCount = 0;
  let nonNumericCount = 0;

  for (const row of dataRows) {
    const cell = classifyCell(row[index]);
    if (cell.kind === 'numeric') numericCount += 1;
    else if (cell.kind === 'missing') missingCount += 1;
    else nonNumericCount += 1;
  }

  const nonEmptyCount = dataRows.length - missingCount;
  let inferredType = 'empty';
  if (numericCount > 0 && nonNumericCount === 0) inferredType = 'numeric';
  else if (numericCount > 0 && nonNumericCount > 0) inferredType = 'mixed';
  else if (nonNumericCount > 0) inferredType = 'categorical';

  return { name, inferred_type: inferredType, non_empty_count: nonEmptyCount, numeric_count: numericCount, missing_count: missingCount, non_numeric_count: nonNumericCount };
}

function firstRowsWith(dataRows, columnIndex, kind) {
  const selected = [];
  for (let index = 0; index < dataRows.length && selected.length < 10; index += 1) {
    if (classifyCell(dataRows[index][columnIndex]).kind === kind) selected.push(index + 1);
  }
  return selected;
}

function keySummary(dataRows, keyIndex) {
  let missingCount = 0;
  let duplicateCount = 0;
  const seen = new Set();
  for (const row of dataRows) {
    const value = String(row[keyIndex] ?? '').trim();
    if (isMissingValue(value)) {
      missingCount += 1;
    } else if (seen.has(value)) {
      duplicateCount += 1;
    } else {
      seen.add(value);
    }
  }
  return { unique_count: seen.size, missing_count: missingCount, duplicate_count: duplicateCount };
}

export async function profileData(args, { workspaceRoot } = {}) {
  validateProfileArgs(args);

  const file = await resolveWorkspaceCsv(args.file_path, workspaceRoot);
  const { bytes, text } = await readUtf8File(file.absolutePath);
  const rows = parseCsv(text, { maxRows: MAX_CSV_ROWS });
  const headers = rows[0].map((header) => header.trim());
  const dataRows = rows.slice(1);
  const issues = [];
  const warnings = [];

  if (headers.some((header) => header === '')) issues.push('One or more column names are empty. Give every CSV column a name.');
  const duplicateHeaders = headers.filter((name, index) => headers.indexOf(name) !== index);
  if (duplicateHeaders.length > 0) issues.push('Column names must be unique after trimming spaces.');

  const expectedWidth = headers.length;
  const malformedRows = dataRows.reduce((indices, row, index) => {
    if (row.length !== expectedWidth) indices.push(index + 1);
    return indices;
  }, []);
  if (malformedRows.length > 0) {
    issues.push(`${malformedRows.length} CSV data row(s) have a different number of cells than the header; first affected row(s): ${malformedRows.slice(0, 10).join(', ')}.`);
  }

  const beforeIndex = headers.indexOf(args.before_column);
  const afterIndex = headers.indexOf(args.after_column);
  const keyName = args.pairing_key.trim();
  const keyIndex = keyName ? headers.indexOf(keyName) : -1;
  if (beforeIndex < 0) issues.push(`Column "${args.before_column}" was not found.`);
  if (afterIndex < 0) issues.push(`Column "${args.after_column}" was not found.`);
  if (keyName && keyIndex < 0) issues.push(`Pairing key column "${keyName}" was not found.`);
  if (keyName && [beforeIndex, afterIndex].includes(keyIndex)) issues.push('The pairing key must be a separate column from the measurements.');

  const columns = headers.map((name, index) => summarizeColumn(name, index, dataRows));
  const beforeColumn = columns[beforeIndex] ?? null;
  const afterColumn = columns[afterIndex] ?? null;
  const beforeMissing = beforeColumn?.missing_count ?? 0;
  const afterMissing = afterColumn?.missing_count ?? 0;
  const beforeNonNumeric = beforeColumn?.non_numeric_count ?? 0;
  const afterNonNumeric = afterColumn?.non_numeric_count ?? 0;

  if (beforeNonNumeric > 0) {
    issues.push(`The before column contains ${beforeNonNumeric} non-numeric value(s); first affected data row(s): ${firstRowsWith(dataRows, beforeIndex, 'nonnumeric').join(', ')}. Correct them before analysis.`);
  }
  if (afterNonNumeric > 0) {
    issues.push(`The after column contains ${afterNonNumeric} non-numeric value(s); first affected data row(s): ${firstRowsWith(dataRows, afterIndex, 'nonnumeric').join(', ')}. Correct them before analysis.`);
  }

  let pairingKeyStats = null;
  let pairingBasis = 'not_applicable';
  if (args.design === 'paired') {
    if (keyIndex >= 0) {
      pairingBasis = 'id_column';
      pairingKeyStats = keySummary(dataRows, keyIndex);
      if (pairingKeyStats.missing_count > 0) issues.push(`The pairing key has ${pairingKeyStats.missing_count} missing value(s). Every experimental unit needs an ID.`);
      if (pairingKeyStats.duplicate_count > 0) issues.push(`The pairing key has ${pairingKeyStats.duplicate_count} duplicate value(s). Each experimental unit ID must be unique.`);
    } else if (args.row_order_confirmed) {
      pairingBasis = 'user_confirmed_row_order';
    }
  }

  let completePairCount = null;
  let droppedIncompletePairs = null;
  const availableBeforeCount = beforeColumn?.numeric_count ?? 0;
  const availableAfterCount = afterColumn?.numeric_count ?? 0;
  if (beforeIndex >= 0 && afterIndex >= 0) {
    if (args.design === 'paired') {
      completePairCount = dataRows.reduce((count, row) => (
        classifyCell(row[beforeIndex]).kind === 'numeric' && classifyCell(row[afterIndex]).kind === 'numeric' ? count + 1 : count
      ), 0);
      droppedIncompletePairs = dataRows.length - completePairCount;
      if (droppedIncompletePairs > 0) {
        warnings.push(`${droppedIncompletePairs} incomplete pair(s) were found. The analysis request must record whether complete-case exclusion is allowed; the statistical runner blocks exclusion by default.`);
      }
    } else if (beforeMissing > 0 || afterMissing > 0) {
      warnings.push(`${beforeMissing} before and ${afterMissing} after measurement(s) are missing. The analysis request must record whether incomplete cases may be excluded; the statistical runner blocks exclusion by default.`);
    }
  }

  if (args.design === 'paired' && completePairCount !== null && completePairCount < 2) {
    issues.push('At least two complete matched pairs are required.');
  }
  if (args.design === 'independent' && (availableBeforeCount < 2 || availableAfterCount < 2)) {
    issues.push('At least two numeric observations in each independent group are required.');
  }

  const run = await createRunDirectory(file.root);
  const inspectedAt = new Date().toISOString();
  const fileHash = sha256(bytes);
  const profile = {
    run_id: run.runId,
    file_name: basename(file.fileName),
    file_size_bytes: bytes.length,
    file_sha256: fileHash,
    row_count: dataRows.length,
    columns,
    design: args.design,
    pairing_basis: pairingBasis,
    pairing_key: keyName || null,
    pairing_key_stats: pairingKeyStats,
    row_order_confirmed: args.row_order_confirmed,
    before_column: args.before_column,
    after_column: args.after_column,
    before_numeric_count: beforeColumn?.numeric_count ?? 0,
    after_numeric_count: afterColumn?.numeric_count ?? 0,
    before_missing_count: beforeMissing,
    after_missing_count: afterMissing,
    before_non_numeric_count: beforeNonNumeric,
    after_non_numeric_count: afterNonNumeric,
    complete_pair_count: completePairCount,
    dropped_incomplete_pairs: droppedIncompletePairs,
    available_before_count: availableBeforeCount,
    available_after_count: availableAfterCount,
    issues,
    warnings,
    ready_for_analysis: issues.length === 0,
    inspected_at: inspectedAt,
  };

  try {
    await writeJsonArtifact(run.runDirectory, 'input-summary.json', {
      run_id: run.runId,
      file_name: file.fileName,
      workspace_relative_path: file.relativePath,
      file_size_bytes: bytes.length,
      file_sha256: fileHash,
      row_count: dataRows.length,
      inspected_at: inspectedAt,
      source_csv_copied: false,
    });
    await writeJsonArtifact(run.runDirectory, 'data-profile.json', profile);
  } catch (error) {
    try {
      await rm(run.runDirectory, { recursive: true, force: true });
    } catch (cleanupError) {
      const message = error instanceof Error ? error.message : String(error);
      const wrapped = new Error(`Could not save the complete data profile: ${message}. A partial run may remain at ${run.relativeDirectory}.`, { cause: error });
      wrapped.code = 'PROFILE_ARTIFACT_WRITE_FAILED';
      wrapped.cleanupError = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      throw wrapped;
    }
    throw error;
  }

  return { ...profile, artifact_directory: run.relativeDirectory };
}
