import { setImmediate as yieldEventLoop } from 'node:timers/promises';

const MISSING_TOKENS = new Set([
  '', 'na', 'n/a', 'n.a.', 'null', 'none', 'nan', 'missing', 'unknown', '.',
]);

const NUMERIC_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

export const MAX_CSV_COLUMNS = 512;
export const MAX_CSV_CELLS = 2_000_000;
export const CSV_COOPERATIVE_BATCH_SIZE = 8192;

function createCsvParser(text, {
  maxRows = 250_000,
  maxColumns = MAX_CSV_COLUMNS,
  maxCells = MAX_CSV_CELLS,
} = {}) {
  if (typeof text !== 'string') throw new TypeError('CSV content must be text');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  let afterQuote = false;
  let recordNumber = 1;
  let totalCells = 0;
  let index = 0;

  const finishCell = () => {
    if (row.length >= maxColumns) {
      throw new Error(`CSV exceeds the supported ${maxColumns.toLocaleString()}-column limit`);
    }
    row.push(cell);
    cell = '';
    afterQuote = false;
  };

  const finishRow = () => {
    finishCell();
    if (!(row.length === 1 && row[0] === '')) {
      totalCells += row.length;
      if (totalCells > maxCells) {
        throw new Error(`CSV exceeds the supported ${maxCells.toLocaleString()}-cell limit`);
      }
      rows.push(row);
      if (rows.length > maxRows + 1) {
        throw new Error(`CSV exceeds the ${maxRows.toLocaleString()} data-row limit`);
      }
    }
    row = [];
    recordNumber += 1;
  };

  const consumeUntil = (limit) => {
    for (; index < limit; index += 1) {
      const character = text[index];

      if (inQuotes) {
        if (character === '"') {
          if (text[index + 1] === '"') {
            cell += '"';
            index += 1;
          } else {
            inQuotes = false;
            afterQuote = true;
          }
        } else if (character === '\r') {
          cell += '\n';
          if (text[index + 1] === '\n') index += 1;
        } else {
          cell += character;
        }
        continue;
      }

      if (afterQuote) {
        if (character === ',') {
          finishCell();
        } else if (character === '\n' || character === '\r') {
          if (character === '\r' && text[index + 1] === '\n') index += 1;
          finishRow();
        } else if (character !== ' ' && character !== '\t') {
          throw new Error(`Unexpected character after a quoted field in CSV record ${recordNumber}`);
        }
        continue;
      }

      if (character === '"') {
        if (cell.length !== 0) {
          throw new Error(`Unexpected quote in an unquoted field in CSV record ${recordNumber}`);
        }
        inQuotes = true;
      } else if (character === ',') {
        finishCell();
      } else if (character === '\n' || character === '\r') {
        if (character === '\r' && text[index + 1] === '\n') index += 1;
        finishRow();
      } else {
        cell += character;
      }
    }
  };

  const finish = () => {
    if (inQuotes) throw new Error(`Unclosed quoted field in CSV record ${recordNumber}`);
    if (cell.length > 0 || row.length > 0 || afterQuote) finishRow();

    if (rows.length === 0) throw new Error('CSV is empty');
    return rows;
  };

  return { length: text.length, consumeUntil, finish };
}

export function parseCsv(text, options = {}) {
  const parser = createCsvParser(text, options);
  parser.consumeUntil(parser.length);
  return parser.finish();
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  const error = new Error('CSV parsing was cancelled.');
  error.name = 'AbortError';
  throw error;
}

export function yieldForCsvBatch(index, signal) {
  if ((index + 1) % CSV_COOPERATIVE_BATCH_SIZE !== 0) return null;
  return yieldEventLoop().then(() => throwIfAborted(signal));
}

export async function parseCsvAsync(text, {
  yieldEveryChars = 64 * 1024,
  signal,
  ...parseOptions
} = {}) {
  if (!Number.isSafeInteger(yieldEveryChars) || yieldEveryChars < 1) {
    throw new TypeError('yieldEveryChars must be a positive safe integer.');
  }
  const parser = createCsvParser(text, parseOptions);
  throwIfAborted(signal);
  for (let end = Math.min(yieldEveryChars, parser.length); end < parser.length; end = Math.min(end + yieldEveryChars, parser.length)) {
    parser.consumeUntil(end);
    await yieldEventLoop();
    throwIfAborted(signal);
  }
  parser.consumeUntil(parser.length);
  throwIfAborted(signal);
  return parser.finish();
}

export function classifyCell(rawValue) {
  const value = String(rawValue ?? '').trim();
  if (MISSING_TOKENS.has(value.toLocaleLowerCase('en-US'))) return { kind: 'missing' };
  if (!NUMERIC_PATTERN.test(value)) return { kind: 'nonnumeric' };

  const number = Number(value);
  if (!Number.isFinite(number)) return { kind: 'nonnumeric' };
  return { kind: 'numeric', value: number };
}

export function isMissingValue(rawValue) {
  return classifyCell(rawValue).kind === 'missing';
}

export async function serializeCsvRows(rows, { signal } = {}) {
  const encodedChunks = [];
  let pendingRows = [];
  let totalBytes = 0;
  for (let index = 0; index < rows.length; index += 1) {
    pendingRows.push(rows[index].map((value) => {
      const text = String(value ?? '');
      return /[",\r\n]/u.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
    }).join(','));
    if ((index + 1) % CSV_COOPERATIVE_BATCH_SIZE === 0) {
      const chunk = Buffer.from(pendingRows.join('\n') + '\n', 'utf8');
      encodedChunks.push(chunk);
      totalBytes += chunk.length;
      pendingRows = [];
      await yieldEventLoop();
      throwIfAborted(signal);
    }
  }
  if (pendingRows.length > 0) {
    const chunk = Buffer.from(pendingRows.join('\n') + '\n', 'utf8');
    encodedChunks.push(chunk);
    totalBytes += chunk.length;
  }
  throwIfAborted(signal);
  return Buffer.concat(encodedChunks, totalBytes);
}
