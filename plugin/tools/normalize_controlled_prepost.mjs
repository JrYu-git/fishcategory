import { randomUUID } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { classifyCell, parseCsv } from '../lib/csv.mjs';
import { MAX_CSV_BYTES, MAX_CSV_ROWS, pathIsWithin, readUtf8File, resolveWorkspaceCsv, sha256 } from '../lib/workspace.mjs';

const csvCell = (value) => {
  const text = String(value ?? '');
  return /[",\r\n]/u.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
};

export async function normalizeControlledPrepost(args, { workspaceRoot } = {}) {
  const fields = ['file_path', 'unit_column', 'group_column', 'time_column', 'value_column', 'control_group', 'intervention_group', 'baseline_time', 'followup_time'];
  for (const field of fields) if (typeof args?.[field] !== 'string' || !args[field].trim()) throw new Error(`${field} is required.`);
  const mappedColumns = [args.unit_column, args.group_column, args.time_column, args.value_column];
  if (new Set(mappedColumns).size !== mappedColumns.length) throw new Error('Unit, group, time, and value columns must be distinct.');
  if (args.control_group === args.intervention_group || args.baseline_time === args.followup_time) throw new Error('Group labels and time labels must each identify two different levels.');
  const file = await resolveWorkspaceCsv(args.file_path, workspaceRoot);
  const { bytes, text } = await readUtf8File(file.absolutePath);
  const rows = parseCsv(text, { maxRows: MAX_CSV_ROWS });
  const headers = rows[0].map((cell) => String(cell).trim());
  if (headers.some((name) => !name) || new Set(headers).size !== headers.length) throw new Error('CSV headers must be non-empty and unique.');
  const indices = Object.fromEntries(mappedColumns.map((name) => [name, headers.indexOf(name)]));
  for (const [name, index] of Object.entries(indices)) if (index < 0) throw new Error(`Mapped column "${name}" was not found.`);
  const observations = new Map();
  const unitsByGroup = new Map([[args.control_group, new Set()], [args.intervention_group, new Set()]]);
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.length !== headers.length) throw new Error(`CSV row ${i} has a different number of cells than the header.`);
    const unit = String(row[indices[args.unit_column]]).trim();
    const group = String(row[indices[args.group_column]]).trim();
    const time = String(row[indices[args.time_column]]).trim();
    if (!unit || ![args.control_group, args.intervention_group].includes(group) || ![args.baseline_time, args.followup_time].includes(time)) {
      throw new Error(`Row ${i} has a missing unit or an unselected group/time label.`);
    }
    const key = group + '\u0000' + unit + '\u0000' + time;
    if (observations.has(key)) throw new Error(`Duplicate unit/group/time key at data row ${i}.`);
    const rawValue = row[indices[args.value_column]];
    const parsed = classifyCell(rawValue);
    if (parsed.kind === 'nonnumeric') throw new Error(`Non-numeric outcome at data row ${i}; correct the source before converting.`);
    observations.set(key, parsed.kind === 'missing' ? null : parsed.value);
    unitsByGroup.get(group).add(unit);
  }
  const groupChanges = new Map([[args.control_group, []], [args.intervention_group, []]]);
  let incompleteUnits = 0;
  for (const group of [args.control_group, args.intervention_group]) {
    for (const unit of unitsByGroup.get(group)) {
      const baseline = observations.get(group + '\u0000' + unit + '\u0000' + args.baseline_time);
      const followup = observations.get(group + '\u0000' + unit + '\u0000' + args.followup_time);
      if (baseline === undefined || followup === undefined) throw new Error(`Unit "${unit}" in group "${group}" does not have exactly one row for both selected times.`);
      if (baseline === null || followup === null) {
        groupChanges.get(group).push(null);
        incompleteUnits += 1;
      } else {
        groupChanges.get(group).push(followup - baseline);
      }
    }
  }
  if (groupChanges.get(args.control_group).length < 2 || groupChanges.get(args.intervention_group).length < 2) {
    throw new Error('Each group needs at least two units for a difference-in-changes comparison.');
  }
  const outputRows = [['group', 'value']];
  for (const group of [args.control_group, args.intervention_group]) {
    for (const change of groupChanges.get(group)) outputRows.push([group, change === null ? '' : change]);
  }
  const output = Buffer.from(outputRows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n', 'utf8');
  if (outputRows.length - 1 > MAX_CSV_ROWS || output.length > MAX_CSV_BYTES) throw new Error('Normalized change-score CSV exceeds a supported size limit.');
  const directory = path.join(file.root, 'uploads');
  await mkdir(directory, { recursive: true });
  const canonical = await realpath(directory);
  if (!pathIsWithin(file.root, canonical)) throw new Error('The import directory resolves outside the active workspace.');
  const id = randomUUID();
  const outputPath = path.join(canonical, `did-changes-${id}.csv`);
  const metadataPath = path.join(canonical, `did-changes-${id}.source.json`);
  const digest = sha256(bytes);
  const metadata = {
    schema_version: 1,
    input_mode: 'controlled_pre_post',
    output_sha256: sha256(output),
    source_files: [
      { path: file.relativePath, sha256: digest, column: args.value_column, group: args.control_group, structural_tail_rows: 0 },
      { path: file.relativePath, sha256: digest, column: args.value_column, group: args.intervention_group, structural_tail_rows: 0 },
    ],
    before_rows: groupChanges.get(args.control_group).length,
    after_rows: groupChanges.get(args.intervention_group).length,
    transformation: {
      method_id: 'difference_in_differences_change_scores_v1',
      unit_column: args.unit_column,
      group_column: args.group_column,
      time_column: args.time_column,
      value_column: args.value_column,
      control_group: args.control_group,
      intervention_group: args.intervention_group,
      baseline_time: args.baseline_time,
      followup_time: args.followup_time,
      incomplete_unit_count: incompleteUnits,
      contrast: '(intervention follow-up − intervention baseline) − (control follow-up − control baseline)',
      causal_limit: 'In non-randomized studies, causal interpretation additionally requires a defensible parallel-trends assumption and no relevant differential co-interventions or composition changes.',
    },
  };
  await writeFile(outputPath, output, { flag: 'wx', mode: 0o600 });
  await writeFile(metadataPath, JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return {
    file_path: path.relative(file.root, outputPath).split(path.sep).join('/'),
    data_layout: 'long',
    group_column: 'group',
    value_column: 'value',
    before_column: args.control_group,
    after_column: args.intervention_group,
    output_sha256: metadata.output_sha256,
    source_metadata_path: path.relative(file.root, metadataPath).split(path.sep).join('/'),
    source_files: metadata.source_files,
    transformation: metadata.transformation,
    row_count: outputRows.length - 1,
  };
}
