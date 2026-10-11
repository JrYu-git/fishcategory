import { randomUUID } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { classifyCell, parseCsv } from '../lib/csv.mjs';
import { MAX_CSV_BYTES, MAX_CSV_ROWS, pathIsWithin, readUtf8File, resolveWorkspaceCsv, sha256 } from '../lib/workspace.mjs';

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/u.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

async function loadTable(filePath, workspaceRoot) {
  const file = await resolveWorkspaceCsv(filePath, workspaceRoot);
  const { bytes, text } = await readUtf8File(file.absolutePath);
  const rows = parseCsv(text, { maxRows: MAX_CSV_ROWS });
  const headers = rows[0].map((cell) => String(cell).trim());
  if (headers.some((name) => !name) || new Set(headers).size !== headers.length) throw new Error('Source CSV headers must be non-empty and unique.');
  const dataRows = rows.slice(1);
  if (dataRows.some((row) => row.length !== headers.length)) throw new Error('Source CSV has a data row with a different number of cells than its header.');
  return { file, bytes, headers, dataRows };
}

function selectedCells(table, column, skipStructuralTail) {
  const index = table.headers.indexOf(column);
  if (index < 0) throw new Error(`Measurement column "${column}" was not found in ${table.file.relativePath}.`);
  const cells = table.dataRows.map((row) => row[index]);
  let end = cells.length;
  if (skipStructuralTail) {
    while (end > 0 && classifyCell(cells[end - 1]).kind === 'missing') end -= 1;
  }
  const kept = cells.slice(0, end);
  if (kept.some((cell) => classifyCell(cell).kind === 'nonnumeric')) {
    throw new Error(`Measurement column "${column}" contains non-numeric values. Correct them before normalization.`);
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
  const before = selectedCells(first, args.before_column, args.trailing_blanks_are_structural);
  const after = selectedCells(second, args.after_column, args.trailing_blanks_are_structural);
  if (before.cells.length < 2 || after.cells.length < 2) throw new Error('Each group needs at least two observation rows after structural-tail handling.');
  const outputRows = [['group', 'value']];
  for (const cell of before.cells) outputRows.push([args.before_group, cell]);
  for (const cell of after.cells) outputRows.push([args.after_group, cell]);
  if (outputRows.length - 1 > MAX_CSV_ROWS) throw new Error('Normalized CSV exceeds the supported data-row limit.');
  const normalized = Buffer.from(outputRows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n', 'utf8');
  if (normalized.length > MAX_CSV_BYTES) throw new Error('Normalized CSV exceeds the supported 25 MB limit.');

  const directory = path.join(first.file.root, 'uploads');
  await mkdir(directory, { recursive: true });
  const canonical = await realpath(directory);
  if (!pathIsWithin(first.file.root, canonical)) throw new Error('The import directory resolves outside the active workspace.');
  const id = randomUUID();
  const csvPath = path.join(canonical, `normalized-${id}.csv`);
  const metadataPath = path.join(canonical, `normalized-${id}.source.json`);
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
  await writeFile(csvPath, normalized, { flag: 'wx', mode: 0o600 });
  await writeFile(metadataPath, JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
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
