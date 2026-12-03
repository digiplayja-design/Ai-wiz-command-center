import { parentPort, workerData } from 'node:worker_threads';
import * as XLSX from 'xlsx';
import yauzl from 'yauzl';
import { zipDirectory } from './archive_security.mjs';

const MAX_EXPANDED_BYTES = 30 * 1024 * 1024;
const MAX_XML_BYTES = 8 * 1024 * 1024;
const OLE_MAGIC = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const { limits, extension, sourceIndex } = workerData;

function fail(message, code = 'agent_spreadsheet_invalid', statusCode = 422) {
  throw Object.assign(new Error(message), { publicSpreadsheetError: true, code, statusCode });
}

async function inspectXlsx(buffer) {
  if (!buffer.subarray(0, 4).equals(Buffer.from('504b0304', 'hex'))) {
    fail('This XLSX file is not readable. Unlock password-protected workbooks and save them as XLSX again.');
  }
  const directory = zipDirectory(buffer);
  let position = directory.start;
  for (let index = 0; index < directory.count; index++) {
    if (buffer.readUInt16LE(position + 8) & 1) {
      fail('This workbook is encrypted. Save an unlocked XLSX workbook and try again.');
    }
    position += 46 + buffer.readUInt16LE(position + 28)
      + buffer.readUInt16LE(position + 30) + buffer.readUInt16LE(position + 32);
  }
  const archive = await yauzl.fromBufferPromise(buffer, {
    lazyEntries: true, validateEntrySizes: true, strictFileNames: true,
  });
  const names = new Set();
  let total = 0;
  try {
    for await (const entry of archive.eachEntry()) {
      if (names.size >= 1000 || names.has(entry.fileName) || entry.isEncrypted()) {
        fail('This workbook is too complex or encrypted. Save an unlocked, smaller XLSX workbook.');
      }
      names.add(entry.fileName);
      const maximum = /\.(xml|rels)$/i.test(entry.fileName) ? MAX_XML_BYTES : MAX_EXPANDED_BYTES;
      if (entry.uncompressedSize > maximum || entry.uncompressedSize > MAX_EXPANDED_BYTES - total) {
        fail('This workbook expands beyond the processing limit. Split it into smaller workbooks.', 'agent_spreadsheet_expansion_limit');
      }
      if (entry.fileName.endsWith('/')) continue;
      const stream = await archive.openReadStreamPromise(entry);
      let length = 0;
      for await (const chunk of stream) {
        length += chunk.length;
        total += chunk.length;
        // Actual streamed sizes are checked as well as ZIP declarations.
        if (length > maximum || total > MAX_EXPANDED_BYTES) {
          stream.destroy();
          fail('This workbook expands beyond the processing limit. Split it into smaller workbooks.', 'agent_spreadsheet_expansion_limit');
        }
      }
    }
    if (!names.has('[Content_Types].xml') || !names.has('xl/workbook.xml')) {
      fail('This file does not contain an Excel XLSX workbook. Export it as XLSX or CSV.');
    }
  } finally {
    archive.close();
  }
}

function decodeCsv(buffer) {
  try {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) {
      return new TextDecoder('utf-16le', { fatal: true }).decode(buffer);
    }
    if (buffer[0] === 0xfe && buffer[1] === 0xff) {
      return new TextDecoder('utf-16be', { fatal: true }).decode(buffer);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    fail('This CSV text encoding is not readable. Save it as UTF-8 CSV and try again.');
  }
}

function csvSeparator(text) {
  const counts = new Map([[',', 0], [';', 0], ['\t', 0]]);
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted && /[\r\n]/.test(text[i]) && [...counts.values()].some(Boolean)) break;
    else if (!quoted && counts.has(text[i])) counts.set(text[i], counts.get(text[i]) + 1);
  }
  return [...counts].sort((left, right) => right[1] - left[1])[0][0];
}

function readCsv(buffer) {
  let text = decodeCsv(buffer), line = 1, startLine = 1;
  if (text.includes('\0')) fail('This CSV contains binary data. Export it as UTF-8 CSV.');
  const declared = /^sep=([,;\t])\r?\n/i.exec(text);
  const separator = declared?.[1] ?? csvSeparator(text);
  if (declared) { text = text.slice(declared[0].length); line = startLine = 2; }
  const rows = [];
  let cells = [], value = '', quoted = false, closed = false, column = 0, totalCells = 0;
  const finishCell = () => {
    if (value !== '') {
      if (++totalCells > limits.maximumCells) fail('This spreadsheet contains too many populated cells. Split it into smaller files.', 'agent_spreadsheet_cell_limit');
      cells.push({ column, value, textual: true, missingFormulaResult: false });
    }
    column++;
    if (column > 16_384) fail('This CSV contains more columns than an Excel worksheet.', 'agent_spreadsheet_column_limit');
    value = ''; closed = false;
  };
  const finishRow = () => {
    finishCell();
    if (cells.length) rows.push({ number: startLine, cells });
    if (rows.length > limits.maximumRows) fail('This spreadsheet contains too many populated rows. Split it into smaller files.', 'agent_spreadsheet_row_limit');
    cells = []; column = 0;
  };
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') { value += '"'; index++; }
        else { quoted = false; closed = true; }
      } else {
        value += character;
        if (character === '\n' || (character === '\r' && text[index + 1] !== '\n')) line++;
      }
    } else if (character === '"' && !value && !closed) quoted = true;
    else if (character === separator) finishCell();
    else if (character === '\r' || character === '\n') {
      if (character === '\r' && text[index + 1] === '\n') index++;
      finishRow(); line++; startLine = line;
    } else {
      if (closed && character.trim()) fail('This CSV contains an invalid quoted field. Export it again as CSV.');
      if (!closed) value += character;
    }
    if (value.length > limits.maximumChunkCharacters) fail(`CSV row ${startLine} contains too much text for one memory. Split that row across smaller records.`, 'agent_spreadsheet_row_too_large');
  }
  if (quoted) fail('This CSV has an unfinished quoted field. Export it again as CSV.');
  finishRow();
  return [{ name: 'CSV', visibility: 'visible', rowNumbering: 'source-lines', rows }];
}

function cellValue(cell) {
  if (!cell || cell.t === 'z') {
    if (!cell?.f) return null;
  }
  if (cell.f && (cell.v == null || cell.t === 'z')) {
    return { value: '[Formula has no saved result]', textual: false, missingFormulaResult: true };
  }
  if (cell.v == null) return null;
  // SheetJS reads cached results only. No formula evaluator, macro interpreter,
  // hyperlink fetch, embedded object, or external-link update is invoked.
  let value = cell.t === 's' || cell.t === 'str'
    ? String(cell.v)
    : cell.w != null ? String(cell.w) : String(XLSX.utils.format_cell(cell));
  if (typeof cell.v === 'number') {
    if (!Number.isFinite(cell.v)) fail('This spreadsheet contains an invalid numeric cell. Export it again as XLSX or CSV.');
    const raw = String(cell.v);
    const formattedDisplayWasBlank = value === '';
    if (formattedDisplayWasBlank) value = raw;
    // Formatting can hide a populated value, round away precision, or add
    // significant leading zeros to an identifier. Preserve both representations.
    return {
      value, textual: false, missingFormulaResult: false,
      ...(formattedDisplayWasBlank || value !== raw ? { rawNumber: cell.v } : {}),
      ...(formattedDisplayWasBlank ? { formattedDisplayWasBlank: true } : {}),
    };
  }
  if (value === '' && !cell.f) return null;
  return { value, textual: ['s', 'str'].includes(cell.t), missingFormulaResult: false };
}

function renderedCell(cell) {
  const display = JSON.stringify(cell.value);
  return Object.hasOwn(cell, 'rawNumber')
    ? `${display} [${cell.formattedDisplayWasBlank ? 'formatted display blank; ' : ''}stored number: ${cell.rawNumber}]`
    : display;
}

async function readWorkbook(buffer) {
  if (extension === 'xlsx') await inspectXlsx(buffer);
  else if (!buffer.subarray(0, OLE_MAGIC.length).equals(OLE_MAGIC)) {
    fail('This XLS file is not a binary Excel workbook. Export it as XLSX or CSV and try again.');
  }
  const workbook = XLSX.read(buffer, {
    type: 'buffer', dense: false, raw: true, cellText: true, cellNF: true,
    cellFormula: true, cellHTML: false, cellDates: false, sheetStubs: true,
    bookVBA: false, bookFiles: false, bookDeps: false,
    // Deliberately no sheetRows: successful previews cover the entire workbook.
  });
  if (!workbook.SheetNames?.length) fail('This workbook contains no worksheets.', 'agent_spreadsheet_empty');
  if (workbook.SheetNames.length > limits.maximumSheets) fail('This workbook contains more than 100 worksheets. Split it into smaller files.', 'agent_spreadsheet_sheet_limit');
  let totalCells = 0, totalRows = 0;
  return workbook.SheetNames.map((name, index) => {
    const sheet = workbook.Sheets[name];
    if (!sheet || typeof sheet !== 'object') fail('A worksheet could not be read. Export the workbook again as XLSX.');
    const rows = new Map();
    for (const address of Object.keys(sheet)) {
      if (address.startsWith('!')) continue;
      if (!/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(address)) fail('This workbook contains an invalid cell address. Export it again as XLSX.');
      const coordinate = XLSX.utils.decode_cell(address);
      if (coordinate.c > 16_383 || coordinate.r > 1_048_575) fail('This workbook contains a cell outside the Excel worksheet limits.');
      const contents = cellValue(sheet[address]);
      if (!contents) continue;
      if (++totalCells > limits.maximumCells) fail('This workbook contains too many populated cells. Split it into smaller files.', 'agent_spreadsheet_cell_limit');
      if (!rows.has(coordinate.r)) {
        if (++totalRows > limits.maximumRows) fail('This workbook contains too many populated rows. Split it into smaller files.', 'agent_spreadsheet_row_limit');
        rows.set(coordinate.r, { number: coordinate.r + 1, cells: [] });
      }
      rows.get(coordinate.r).cells.push({ column: coordinate.c, ...contents });
    }
    const hidden = workbook.Workbook?.Sheets?.[index]?.Hidden;
    return {
      name, visibility: hidden === 2 ? 'very-hidden' : hidden ? 'hidden' : 'visible',
      rowNumbering: 'worksheet-rows',
      rows: [...rows.values()].sort((left, right) => left.number - right.number)
        .map(row => ({ ...row, cells: row.cells.sort((left, right) => left.column - right.column) })),
    };
  });
}

function preview(sheets) {
  const suggestions = [], extracted = [], coverageSheets = [];
  let totalRows = 0, totalCells = 0, textCharacters = 0, missingFormulaResults = 0;
  const addText = text => {
    textCharacters += text.length + (extracted.length ? 2 : 0);
    if (textCharacters > limits.maximumTextCharacters) {
      fail('This workbook contains too much text for one complete import. Split it into smaller files.', 'agent_spreadsheet_text_limit');
    }
    extracted.push(text);
  };
  for (const sheet of sheets) {
    totalRows += sheet.rows.length;
    totalCells += sheet.rows.reduce((sum, row) => sum + row.cells.length, 0);
    missingFormulaResults += sheet.rows.reduce((sum, row) => sum + row.cells.filter(cell => cell.missingFormulaResult).length, 0);
    const first = sheet.rows[0];
    // A populated label row after cover titles/blank rows supplies useful context.
    // It is labeled context (not asserted to be a formal table header).
    const context = sheet.rows.slice(0, 20).find(row =>
      row.cells.length >= 2 && row.cells.filter(cell => cell.textual).length >= 2
      && row.cells.every(cell => cell.textual)) || first;
    coverageSheets.push({
      name: sheet.name, visibility: sheet.visibility, rows: sheet.rows.length,
      firstRow: first?.number ?? null, lastRow: sheet.rows.at(-1)?.number ?? null,
      columns: sheet.rows.reduce((maximum, row) => Math.max(maximum, ...row.cells.map(cell => cell.column + 1)), 0),
      contextRow: context?.number ?? null, rowNumbering: sheet.rowNumbering,
    });
    const heading = `Worksheet: ${JSON.stringify(sheet.name)}${sheet.visibility === 'visible' ? '' : ` (${sheet.visibility})`}`;
    if (!first) { addText(`${heading}\nNo populated cells.`); continue; }
    const contextText = context.cells.map(cell => `${XLSX.utils.encode_col(cell.column)}=${renderedCell(cell)}`).join(' | ');
    const prefix = `${heading}\nColumn context (row ${context.number}): ${contextText}\nBlank cells are omitted; cell addresses preserve columns.\n`;
    const rowTexts = sheet.rows.map(row => ({
      row: row.number,
      text: `Row ${row.number}: ` + row.cells.map(cell =>
        `${XLSX.utils.encode_col(cell.column)}${row.number}=${renderedCell(cell)}`).join(' | '),
    }));
    addText(prefix + rowTexts.map(row => row.text).join('\n'));
    let chunk = [];
    const finishChunk = () => {
      if (!chunk.length) return;
      if (suggestions.length >= limits.maximumChunks) {
        fail(`This workbook needs more than ${limits.maximumChunks} memories. Split it into smaller files; no partial import was created.`, 'agent_spreadsheet_chunk_limit');
      }
      const start = chunk[0].row, end = chunk.at(-1).row;
      suggestions.push({
        label: `Spreadsheet ${sheet.name} · rows ${start}–${end}`,
        content: prefix + chunk.map(row => row.text).join('\n'),
        kind: 'fact', tags: ['spreadsheet', 'spreadsheet_rows'], importance: 3,
        // Cell contents cannot reliably disclose their own sensitivity. Keep
        // spreadsheet records marked for private, user-reviewed memory handling.
        sensitive: true, sourceIndex, sourceSheet: sheet.name, sourceRow: start === end ? String(start) : `${start}-${end}`,
      });
      chunk = [];
    };
    let chunkCharacters = prefix.length;
    for (const row of rowTexts) {
      if (prefix.length + row.text.length > limits.maximumChunkCharacters) {
        fail(`Worksheet ${JSON.stringify(sheet.name)}, row ${row.row} is too long for one complete memory. Split that row across smaller records.`, 'agent_spreadsheet_row_too_large');
      }
      if (chunkCharacters + (chunk.length ? 1 : 0) + row.text.length > limits.maximumChunkCharacters) {
        finishChunk(); chunkCharacters = prefix.length;
      }
      chunkCharacters += (chunk.length ? 1 : 0) + row.text.length;
      chunk.push(row);
    }
    finishChunk();
  }
  if (!totalRows) fail('This spreadsheet contains no populated cells to remember.', 'agent_spreadsheet_empty');
  const coverage = {
    complete: true, sheetCount: sheets.length, totalRows, totalCells,
    chunkCount: suggestions.length, textCharacters, missingFormulaResults, sheets: coverageSheets,
  };
  const summary = `Read all ${sheets.length} worksheet${sheets.length === 1 ? '' : 's'}: ${totalRows} populated rows and ${totalCells} populated cells. Prepared ${suggestions.length} complete memory records for your review.`
    + (missingFormulaResults ? ` ${missingFormulaResults} formula cell${missingFormulaResults === 1 ? '' : 's'} had no saved result and ${missingFormulaResults === 1 ? 'is' : 'are'} explicitly marked.` : '');
  return { suggestions, summary, text: extracted.join('\n\n'), coverage };
}

try {
  const bytes = Buffer.from(workerData.bytes);
  const sheets = extension === 'csv' ? readCsv(bytes) : await readWorkbook(bytes);
  parentPort.postMessage({ ok: true, result: preview(sheets) });
} catch (error) {
  parentPort.postMessage({
    ok: false,
    code: error.publicSpreadsheetError ? error.code : 'agent_spreadsheet_invalid',
    statusCode: error.publicSpreadsheetError ? error.statusCode : 422,
    message: error.publicSpreadsheetError ? error.message : 'This spreadsheet could not be read safely. Unlock it or export it again as XLSX or UTF-8 CSV.',
  });
}
