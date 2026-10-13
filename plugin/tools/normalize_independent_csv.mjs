import { randomUUID } from 'node:crypto';

import path from 'node:path';
import { classifyCell, parseCsvAsync, serializeCsvRows, yieldForCsvBatch } from '../lib/csv.mjs';
import { MAX_CSV_BYTES, MAX_CSV_ROWS, readWorkspaceCsv, sha256, writeWorkspaceUploadArtifacts } from '../lib/workspace.mjs';

async function loadTable(filePath, workspaceRoot) {
  const file = await readWorkspaceCsv(filePath, workspaceRoot);
  const { bytes, text } = file;
  const rows = await parseCsvAsync(text, { maxRows: MAX_CSV_ROWS });
  const headers = rows[0].map((cell) => String(cell).trim());
  if (headers.some((name) => !name) || new Set(headers).size !== headers.length) throw new Error('Source CSV headers must be non-empty and unique.');
  const dataRows = rows.slice(1);
  for (let index = 0; index < dataRows.length; index += 1) {
    if (dataRows[index].length !== headers.length) throw new Error('Source CSV has a data row with a different number of cells than its header.');
    const pendingYield = yieldForCsvBatch(index);
    if (pendingYield) await pendingYield;
  }
  return { file, bytes, headers, dataRows };
}

async function selectedCells(table, column, skipStructuralTail) {
  const index = table.headers.indexOf(column);
  if (index < 0) throw new Error(`Measurement column "${column}" was not found in ${table.file.relativePath}.`);
  const cells = [];
  for (let rowIndex = 0; rowIndex < table.dataRows.length; rowIndex += 1) {
    cells.push(table.dataRows[rowIndex][index]);
    const pendingYield = yieldForCsvBatch(rowIndex);
    if (pendingYield) await pendingYield;
  }
  let end = cells.length;
  let tailChecks = 0;
  if (skipStructuralTail) {
    while (end > 0 && classifyCell(cells[end - 1]).kind === 'missing') {
      end -= 1;
      tailChecks += 1;
      const pendingYield = yieldForCsvBatch(tailChecks - 1);
      if (pendingYield) await pendingYield;
    }
  }
  const kept = cells.slice(0, end);
  for (let rowIndex = 0; rowIndex < kept.length; rowIndex += 1) {
    if (classifyCell(kept[rowIndex]).kind === 'nonnumeric') {
      throw new Error(`Measurement column "${column}" contains non-numeric values. Correct them before normalization.`);
    }
    const pendingYield = yieldForCsvBatch(rowIndex);
    if (pendingYield) await pendingYield;
  }
  return { cells: kept, structuralTailCount: cells.length - end };
}

export async function normalizeIndependentCsv(args, { workspaceRoot } = {}) {
  if (!args || typeof args !== 'object' || !['wide', 'two_files'].includes(args.input_mode)) throw new Error('input_mode must be wide or two_files.');
  for (const key of ['file_path', 'before_column', 'after_column', 'before_group', 'after_group']) {
    if (typeof args[key] !== 'string' || !args[key].trim()) throw new Error(`${key} is required.`);
  }
  if (args.before_group === args.after_group) throw new Error('The two group labels must differ.');
  if (typeof args.trailing_blanks_are_structural !== 'boolean') throw new Error('trailing_blanks_are_structural must be explicitly true or false.');
  if (args.input_mode === 'two_files' && (typeof args.second_file_path !== 'string' || !args.second_file_path.trim())) {
    throw new Error('second_file_path is required for two_files mode.');
  }
  const first = await loadTable(args.file_path, workspaceRoot);
  const second = args.input_mode === 'two_files' ? await loadTable(args.second_file_path, workspaceRoot) : first;
  if (args.input_mode === 'two_files' && first.file.absolutePath === second.file.absolutePath) throw new Error('The two group files must be distinct.');
  const before = await selectedCells(first, args.before_column, args.trailing_blanks_are_structural);
  const after = await selectedCells(second, args.after_column, args.trailing_blanks_are_structural);
  if (before.cells.length < 2 || after.cells.length < 2) throw new Error('Each group needs at least two observation rows after structural-tail handling.');
  const outputRows = [['group', 'value']];
  for (let index = 0; index < before.cells.length; index += 1) {
    outputRows.push([args.before_group, before.cells[index]]);
    const pendingYield = yieldForCsvBatch(index);
    if (pendingYield) await pendingYield;
  }
  for (let index = 0; index < after.cells.length; index += 1) {
    outputRows.push([args.after_group, after.cells[index]]);
    const pendingYield = yieldForCsvBatch(index);
    if (pendingYield) await pendingYield;
  }
  if (outputRows.length - 1 > MAX_CSV_ROWS) throw new Error('Normalized CSV exceeds the supported data-row limit.');
  const normalized = await serializeCsvRows(outputRows);
  if (normalized.length > MAX_CSV_BYTES) throw new Error('Normalized CSV exceeds the supported 25 MB limit.');

  const id = randomUUID();
  const csvName = 'normalized-' + id + '.csv';
  const metadataName = 'normalized-' + id + '.source.json';
  const sources = [
    { path: first.file.relativePath, sha256: sha256(first.bytes), column: args.before_column, group: args.before_group, structural_tail_rows: before.structuralTailCount },
    { path: second.file.relativePath, sha256: sha256(second.bytes), column: args.after_column, group: args.after_group, structural_tail_rows: after.structuralTailCount },
  ];
  const metadata = {
    schema_version: 1,
    input_mode: args.input_mode,
    trailing_blanks_are_structural: args.trailing_blanks_are_structural,
    output_sha256: sha256(normalized),
    source_files: sources,
    before_rows: before.cells.length,
    after_rows: after.cells.length,
  };
  const [csvPath, metadataPath] = await writeWorkspaceUploadArtifacts(first.file.root, [
    { fileName: csvName, bytes: normalized },
    { fileName: metadataName, bytes: Buffer.from(JSON.stringify(metadata, null, 2) + '\n', 'utf8') },
  ]);
  return {
    file_path: path.relative(first.file.root, csvPath).split(path.sep).join('/'),
    data_layout: 'long',
    group_column: 'group',
    value_column: 'value',
    before_column: args.before_group,
    after_column: args.after_group,
    output_sha256: metadata.output_sha256,
    source_metadata_path: path.relative(first.file.root, metadataPath).split(path.sep).join('/'),
    source_files: sources,
    row_count: before.cells.length + after.cells.length,
  };
}
