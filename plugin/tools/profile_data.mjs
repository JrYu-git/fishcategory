import { basename } from 'node:path';
import { rm } from 'node:fs/promises';
import { setImmediate as yieldEventLoop } from 'node:timers/promises';
import { classifyCell, isMissingValue, parseCsvAsync } from '../lib/csv.mjs';
import {
  createRunDirectory,
  MAX_CSV_ROWS,
  readWorkspaceCsv,
  readWorkspaceFile,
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
  const layout = args.data_layout ?? 'wide';
  if (!['wide', 'long'].includes(layout)) throw new Error('data_layout must be wide or long.');
  if (layout === 'long') {
    if (args.design !== 'independent') throw new Error('Long layout supports independent groups only.');
    if (typeof args.group_column !== 'string' || !args.group_column.trim() ||
        typeof args.value_column !== 'string' || !args.value_column.trim() ||
        args.group_column === args.value_column) {
      throw new Error('Long layout requires distinct group_column and value_column headers.');
    }
    if (args.group_labels !== undefined && (!Array.isArray(args.group_labels) || args.group_labels.length < 3 || args.group_labels.length > 8 || args.group_labels.some((label) => typeof label !== 'string' || !label.trim()) || new Set(args.group_labels.map((label) => label.trim())).size !== args.group_labels.length)) {
      throw new Error('group_labels must contain 3–8 unique, non-empty exact labels for a multi-group analysis.');
    }
    if (args.group_labels && (!args.group_labels.map((label) => label.trim()).includes(args.before_column) || !args.group_labels.map((label) => label.trim()).includes(args.after_column))) {
      throw new Error('For multi-group analysis, group_labels must include before_column (reference) and after_column (primary comparison).');
    }
  } else if (args.group_labels !== undefined) {
    throw new Error('group_labels is only supported for long-layout independent groups.');
  }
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

const PROFILE_YIELD_ROWS = 8192;
const PROFILE_YIELD_CELLS = 32768;

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  const error = new Error('CSV profiling was cancelled.');
  error.name = 'AbortError';
  throw error;
}

function yieldForRows(index, signal) {
  if ((index + 1) % PROFILE_YIELD_ROWS !== 0) return null;
  return yieldEventLoop().then(() => throwIfAborted(signal));
}

function yieldForCells(work, signal) {
  work.count += 1;
  if (work.count % PROFILE_YIELD_CELLS !== 0) return null;
  return yieldEventLoop().then(() => throwIfAborted(signal));
}

async function summarizeColumn(name, index, dataRows, work, signal) {
  let numericCount = 0;
  let missingCount = 0;
  let nonNumericCount = 0;

  for (let rowIndex = 0; rowIndex < dataRows.length; rowIndex += 1) {
    const row = dataRows[rowIndex];
    const cell = classifyCell(row[index]);
    if (cell.kind === 'numeric') numericCount += 1;
    else if (cell.kind === 'missing') missingCount += 1;
    else nonNumericCount += 1;
    const pendingYield = yieldForCells(work, signal);
    if (pendingYield) await pendingYield;
  }

  const nonEmptyCount = dataRows.length - missingCount;
  let inferredType = 'empty';
  if (numericCount > 0 && nonNumericCount === 0) inferredType = 'numeric';
  else if (numericCount > 0 && nonNumericCount > 0) inferredType = 'mixed';
  else if (nonNumericCount > 0) inferredType = 'categorical';

  return { name, inferred_type: inferredType, non_empty_count: nonEmptyCount, numeric_count: numericCount, missing_count: missingCount, non_numeric_count: nonNumericCount };
}

async function firstRowsWith(dataRows, columnIndex, kind, signal) {
  const selected = [];
  for (let index = 0; index < dataRows.length && selected.length < 10; index += 1) {
    if (classifyCell(dataRows[index][columnIndex]).kind === kind) selected.push(index + 1);
    const pendingYield = yieldForRows(index, signal);
    if (pendingYield) await pendingYield;
  }
  return selected;
}

async function keySummary(dataRows, keyIndex, signal) {
  let missingCount = 0;
  let duplicateCount = 0;
  const seen = new Set();
  for (let index = 0; index < dataRows.length; index += 1) {
    const row = dataRows[index];
    const value = String(row[keyIndex] ?? '').trim();
    if (isMissingValue(value)) {
      missingCount += 1;
    } else if (seen.has(value)) {
      duplicateCount += 1;
    } else {
      seen.add(value);
    }
    const pendingYield = yieldForRows(index, signal);
    if (pendingYield) await pendingYield;
  }
  return { unique_count: seen.size, missing_count: missingCount, duplicate_count: duplicateCount };
}

async function readImportProvenance(file, outputHash) {
  if (!/^(?:normalized|did-changes)-[0-9a-f-]{36}\.csv$/u.test(file.fileName)) return null;
  let metadata;
  try {
    const sidecar = await readWorkspaceFile(file.absolutePath.slice(0, -4) + '.source.json', file.root, {
      expectedExtension: '.json',
      maxBytes: 1024 * 1024,
      label: 'CSV source metadata',
    });
    metadata = JSON.parse(sidecar.bytes.toString('utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new Error('The normalized CSV source metadata is unreadable. Normalize the source files again.');
  }
  if (metadata?.schema_version !== 1 || metadata.output_sha256 !== outputHash ||
      !Array.isArray(metadata.source_files) || metadata.source_files.length !== 2) {
    throw new Error('The normalized CSV source metadata does not match the CSV. Normalize the source files again.');
  }
  for (const source of metadata.source_files) {
    if (typeof source?.path !== 'string' || !/^[0-9a-f]{64}$/u.test(source.sha256 ?? '')) {
      throw new Error('The normalized CSV source metadata is invalid.');
    }
    const input = await readWorkspaceCsv(source.path, file.root);
    if (sha256(input.bytes) !== source.sha256) throw new Error('A normalized CSV source file changed after conversion. Normalize it again.');
  }
  return metadata;
}

export async function profileData(args, { workspaceRoot, signal } = {}) {
  validateProfileArgs(args);

  const file = await readWorkspaceCsv(args.file_path, workspaceRoot);
  const { bytes, text } = file;
  const fileHash = sha256(bytes);
  const importProvenance = await readImportProvenance(file, fileHash);
  const rows = await parseCsvAsync(text, { maxRows: MAX_CSV_ROWS, signal });
  const headers = rows[0].map((header) => header.trim());
  const dataRows = rows.slice(1);
  const issues = [];
  const warnings = [];
  if (importProvenance && (args.data_layout !== 'long' ||
      importProvenance.source_files[0]?.group !== args.before_column ||
      importProvenance.source_files[1]?.group !== args.after_column ||
      importProvenance.before_rows + importProvenance.after_rows !== dataRows.length)) {
    issues.push('The normalized CSV source mapping does not match the selected long-layout groups. Normalize again or correct the group mapping.');
  }

  if (headers.some((header) => header === '')) issues.push('One or more column names are empty. Give every CSV column a name.');
  const seenHeaders = new Set();
  let hasDuplicateHeader = false;
  for (const name of headers) {
    if (seenHeaders.has(name)) hasDuplicateHeader = true;
    else seenHeaders.add(name);
  }
  if (hasDuplicateHeader) issues.push('Column names must be unique after trimming spaces.');

  const expectedWidth = headers.length;
  let malformedRowCount = 0;
  const malformedRows = [];
  for (let index = 0; index < dataRows.length; index += 1) {
    if (dataRows[index].length !== expectedWidth) {
      malformedRowCount += 1;
      if (malformedRows.length < 10) malformedRows.push(index + 1);
    }
    const pendingYield = yieldForRows(index, signal);
    if (pendingYield) await pendingYield;
  }
  if (malformedRowCount > 0) {
    issues.push(`${malformedRowCount} CSV data row(s) have a different number of cells than the header; first affected row(s): ${malformedRows.join(', ')}.`);
  }

  const layout = args.data_layout ?? 'wide';
  const groupIndex = layout === 'long' ? headers.indexOf(args.group_column) : -1;
  const valueIndex = layout === 'long' ? headers.indexOf(args.value_column) : -1;
  const beforeIndex = layout === 'wide' ? headers.indexOf(args.before_column) : valueIndex;
  const afterIndex = layout === 'wide' ? headers.indexOf(args.after_column) : valueIndex;
  const keyName = args.pairing_key.trim();
  const keyIndex = keyName ? headers.indexOf(keyName) : -1;
  if (layout === 'wide' && beforeIndex < 0) issues.push(`Column "${args.before_column}" was not found.`);
  if (layout === 'wide' && afterIndex < 0) issues.push(`Column "${args.after_column}" was not found.`);
  if (layout === 'long' && groupIndex < 0) issues.push(`Group column "${args.group_column}" was not found.`);
  if (layout === 'long' && valueIndex < 0) issues.push(`Value column "${args.value_column}" was not found.`);
  if (keyName && keyIndex < 0) issues.push(`Pairing key column "${keyName}" was not found.`);
  if (keyName && [beforeIndex, afterIndex].includes(keyIndex)) issues.push('The pairing key must be a separate column from the measurements.');

  const profileWork = { count: 0 };
  const columns = [];
  for (let index = 0; index < headers.length; index += 1) {
    columns.push(await summarizeColumn(headers[index], index, dataRows, profileWork, signal));
  }
  let beforeColumn = columns[beforeIndex] ?? null;
  let afterColumn = columns[afterIndex] ?? null;
  let groupSummaries = [];
  if (layout === 'long' && groupIndex >= 0 && valueIndex >= 0) {
    const labels = (args.group_labels ?? [args.before_column, args.after_column]).map((label) => label.trim());
    const groupRows = new Map(labels.map((label) => [label, []]));
    const unexpectedGroups = [];
    for (let index = 0; index < dataRows.length; index += 1) {
      const row = dataRows[index];
      const group = String(row[groupIndex] ?? '').trim();
      if (groupRows.has(group)) groupRows.get(group).push(row);
      else unexpectedGroups.push(index + 1);
      const pendingYield = yieldForRows(index, signal);
      if (pendingYield) await pendingYield;
    }
    if (unexpectedGroups.length) issues.push(`Long-layout group values must match the selected group_labels exactly${args.group_labels ? '' : ` (found more than the two selected labels; provide group_labels for 3+ groups)`}; first unexpected data row(s): ${unexpectedGroups.slice(0, 10).join(', ')}.`);
    const summaries = new Map();
    for (const label of labels) {
      summaries.set(label, await summarizeColumn(label, valueIndex, groupRows.get(label), profileWork, signal));
    }
    beforeColumn = summaries.get(args.before_column) ?? null;
    afterColumn = summaries.get(args.after_column) ?? null;
    groupSummaries = labels.map((label) => {
      const summary = summaries.get(label);
      return { label, numeric_count: summary.numeric_count, missing_count: summary.missing_count, non_numeric_count: summary.non_numeric_count };
    });
  }
  const beforeMissing = beforeColumn?.missing_count ?? 0;
  const afterMissing = afterColumn?.missing_count ?? 0;
  const beforeNonNumeric = beforeColumn?.non_numeric_count ?? 0;
  const afterNonNumeric = afterColumn?.non_numeric_count ?? 0;

  if (beforeNonNumeric > 0 && layout === 'wide') {
    issues.push(`The before column contains ${beforeNonNumeric} non-numeric value(s); first affected data row(s): ${(await firstRowsWith(dataRows, beforeIndex, 'nonnumeric', signal)).join(', ')}. Correct them before analysis.`);
  }
  if (afterNonNumeric > 0 && layout === 'wide') {
    issues.push(`The after column contains ${afterNonNumeric} non-numeric value(s); first affected data row(s): ${(await firstRowsWith(dataRows, afterIndex, 'nonnumeric', signal)).join(', ')}. Correct them before analysis.`);
  }
  if (layout === 'long' && (groupSummaries ?? []).some((group) => group.non_numeric_count > 0)) {
    issues.push(`Long-layout value column contains ${groupSummaries.reduce((total, group) => total + group.non_numeric_count, 0)} non-numeric measurement(s). Correct the affected rows before analysis.`);
  }

  let pairingKeyStats = null;
  let pairingBasis = 'not_applicable';
  if (args.design === 'paired') {
    if (keyIndex >= 0) {
      pairingBasis = 'id_column';
      pairingKeyStats = await keySummary(dataRows, keyIndex, signal);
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
      completePairCount = 0;
      for (let index = 0; index < dataRows.length; index += 1) {
        const row = dataRows[index];
        if (classifyCell(row[beforeIndex]).kind === 'numeric' && classifyCell(row[afterIndex]).kind === 'numeric') completePairCount += 1;
        const pendingYield = yieldForRows(index, signal);
        if (pendingYield) await pendingYield;
      }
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
  if (args.design === 'independent' && (groupSummaries?.length ? groupSummaries.some((group) => group.numeric_count < 2) : (availableBeforeCount < 2 || availableAfterCount < 2))) {
    issues.push('At least two numeric observations in every independent group are required.');
  }
  if (layout === 'long' && (groupSummaries ?? []).some((group) => group.missing_count > 0)) warnings.push('Missing measurements were found in one or more groups. The analysis request must record whether incomplete observations may be excluded; the statistical runner blocks exclusion by default.');

  const run = await createRunDirectory(file.root);
  const inspectedAt = new Date().toISOString();
  const profile = {
    run_id: run.runId,
    file_name: basename(file.fileName),
    file_size_bytes: bytes.length,
    file_sha256: fileHash,
    import_provenance: importProvenance,
    row_count: dataRows.length,
    columns,
    design: args.design,
    data_layout: layout,
    group_column: layout === 'long' ? args.group_column : null,
    value_column: layout === 'long' ? args.value_column : null,
    group_labels: layout === 'long' ? (args.group_labels ?? [args.before_column, args.after_column]).map((label) => label.trim()) : null,
    group_summaries: layout === 'long' ? (groupSummaries ?? []) : [],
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
      import_provenance: importProvenance,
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
