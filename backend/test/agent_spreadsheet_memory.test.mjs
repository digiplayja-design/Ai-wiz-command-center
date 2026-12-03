import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import * as XLSX from 'xlsx';
import {
  agentSpreadsheetLimits,
  analyzeAgentSpreadsheet,
  isAgentSpreadsheetFile,
} from '../agent_spreadsheet_memory.mjs';

const require = createRequire(import.meta.url);
const JSZip = require('jszip');
const upload = (buffer, originalname = 'records.xlsx') => ({ buffer, originalname, mimetype: 'application/octet-stream' });
const bytes = (book, bookType = 'xlsx') => XLSX.write(book, { type: 'buffer', bookType });
function workbook(rows, name = 'Records') {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  return book;
}

test('recognizes Excel/CSV by filename when mobile multipart has a generic MIME type', () => {
  for (const originalname of ['Pits.XLSX', 'older.xls', 'records.csv']) {
    assert.equal(isAgentSpreadsheetFile({ originalname, mimetype: 'application/octet-stream' }), true);
  }
  assert.equal(isAgentSpreadsheetFile({ fileName: 'records.xlsx' }), true);
  assert.equal(isAgentSpreadsheetFile({ extension: 'xlsx' }), true);
  assert.equal(isAgentSpreadsheetFile({ originalname: 'records.txt', extension: 'xlsx' }), false);
  assert.equal(isAgentSpreadsheetFile({ originalname: 'records.pdf' }), false);
});

test('XLSX reads every worksheet, physical rows, formatted IDs, and cached formula values', async () => {
  const book = workbook([[], [], ['Job ID', 'Asset ID', 'Notes', 'Amount', 'Calculated'],
    ['JOB-A', 123, 'First line\nSecond line', 12.5, 5]], 'Field Records');
  book.Sheets['Field Records'].B4.z = '000000';
  book.Sheets['Field Records'].D4.z = '$0.00';
  book.Sheets['Field Records'].E4.f = '2+3';
  book.Sheets['Field Records'].C4.l = { Target: 'https://example.invalid/do-not-follow' };
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Key', 'Value'], ['Hidden record', 'Still retained']]), 'Hidden');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([]), 'Empty');
  book.Workbook = { Sheets: [{ name: 'Field Records', Hidden: 0 }, { name: 'Hidden', Hidden: 1 }, { name: 'Empty', Hidden: 0 }] };
  const buffer = bytes(book), before = Buffer.from(buffer);
  const result = await analyzeAgentSpreadsheet(upload(buffer), { sourceIndex: 2 });
  assert(buffer.equals(before), 'The source bytes are not modified');
  assert.equal(result.coverage.complete, true);
  assert.equal(result.coverage.sheetCount, 3);
  assert.equal(result.coverage.totalRows, 4);
  assert.equal(result.coverage.totalCells, 14);
  assert.deepEqual(result.coverage.sheets.map(sheet => [sheet.name, sheet.rows, sheet.firstRow, sheet.lastRow, sheet.visibility]), [
    ['Field Records', 2, 3, 4, 'visible'], ['Hidden', 2, 1, 2, 'hidden'], ['Empty', 0, null, null, 'visible'],
  ]);
  assert.equal(result.coverage.sheets[0].contextRow, 3);
  assert.match(result.text, /B4="000123"/);
  assert.match(result.text, /C4="First line\\nSecond line"/);
  assert.match(result.text, /D4="\$12\.50"/);
  assert.match(result.text, /E4="5"/);
  assert(!result.text.includes('2+3'));
  assert(!result.text.includes('do-not-follow'));
  assert.match(result.text, /Worksheet: "Hidden" \(hidden\)/);
  assert.match(result.text, /Worksheet: "Empty"\nNo populated cells\./);
  for (const suggestion of result.suggestions) {
    assert.equal(suggestion.sourceIndex, 2);
    assert.equal(suggestion.kind, 'fact');
    assert.equal(suggestion.sensitive, true);
    assert(suggestion.content.length <= agentSpreadsheetLimits.maximumChunkCharacters);
  }
});

test('an uncached formula is marked without guessing or evaluating a result', async () => {
  const book = workbook([['Job ID', 'Value'], ['JOB-F', 10]]);
  book.Sheets.Records.B2.f = 'WEBSERVICE("https://example.invalid/do-not-call")';
  const archive = await JSZip.loadAsync(bytes(book));
  const source = await archive.file('xl/worksheets/sheet1.xml').async('string');
  archive.file('xl/worksheets/sheet1.xml', source.replace(/(<c\b[^>]*\br="B2"[^>]*>[\s\S]*?)<v>[^<]*<\/v>/, '$1'));
  const result = await analyzeAgentSpreadsheet(upload(await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })));
  assert.equal(result.coverage.missingFormulaResults, 1);
  assert.match(result.text, /B2="\[Formula has no saved result\]"/);
  assert(!result.text.includes('WEBSERVICE'));
  assert(!result.text.includes('do-not-call'));
});

test('numeric formatting preserves hidden values, full precision, and formatted identifiers', async () => {
  const book = workbook([['Job ID', 'Hidden number', 'Rounded number', 'Padded ID', 'Cached formula'],
    ['EXACT-ROW', 123, 123.456, 7, 1.23456789]]);
  book.Sheets.Records.B2.z = ';;;';
  book.Sheets.Records.C2.z = '0.0';
  book.Sheets.Records.D2.z = '00000';
  book.Sheets.Records.E2.z = '0.00';
  book.Sheets.Records.E2.f = '1.23456789';
  const result = await analyzeAgentSpreadsheet(upload(bytes(book)));
  assert.equal(result.coverage.totalCells, 10);
  assert.equal(result.coverage.totalRows, 2);
  assert.match(result.text, /B2="123" \[formatted display blank; stored number: 123\]/);
  assert.match(result.text, /C2="123\.5" \[stored number: 123\.456\]/);
  assert.match(result.text, /D2="00007" \[stored number: 7\]/);
  assert.match(result.text, /E2="1\.23" \[stored number: 1\.23456789\]/);
});

test('large worksheets produce bounded complete row chunks, including late and widely spaced rows', async () => {
  const rows = [['Job ID', 'Asset', 'Notes']];
  for (let index = 1; index <= 180; index++) rows.push([`JOB-${index.toString().padStart(5, '0')}`, `ASSET-${index}`, `Operational note for record ${index}.`]);
  const book = workbook(rows);
  XLSX.utils.sheet_add_aoa(book.Sheets.Records, [['TAIL-JOB', 'TAIL-ASSET', 'Record after a blank gap']], { origin: 'A205' });
  const file = upload(bytes(book));
  const result = await analyzeAgentSpreadsheet(file);
  assert(result.suggestions.length > 1);
  assert.equal(result.coverage.totalRows, 182);
  assert.equal(result.coverage.sheets[0].lastRow, 205);
  assert.equal(result.coverage.textCharacters, result.text.length);
  const combined = result.suggestions.map(item => item.content).join('\n');
  for (const row of [...Array.from({ length: 181 }, (_, index) => index + 1), 205]) {
    assert.equal(combined.split(`\nRow ${row}: `).length - 1, 1, `Row ${row} is covered once`);
  }
  for (const item of result.suggestions) {
    assert.match(item.content, /Column context \(row 1\): A="Job ID"/);
    assert.equal(item.sourceSheet, 'Records');
    assert(item.content.length <= 3200);
  }
  assert.match(combined, /A205="TAIL-JOB"/);
  const repeated = await analyzeAgentSpreadsheet(file);
  assert.deepEqual(repeated, result, 'Import previews are deterministic for repeat-file deduplication');
});

test('binary XLS retains all worksheets and formatted values', async () => {
  const book = workbook([['Job ID', 'Asset'], ['XLS-A', 27]], 'First');
  book.Sheets.First.B2.z = '00000';
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Job ID', 'Notes'], ['XLS-B', 'Second worksheet retained']]), 'Second');
  const result = await analyzeAgentSpreadsheet(upload(bytes(book, 'biff8'), 'older.xls'));
  assert.equal(result.coverage.sheetCount, 2);
  assert.equal(result.coverage.totalRows, 4);
  assert.match(result.text, /B2="00027"/);
  assert.match(result.text, /XLS-B/);
});

test('CSV preserves delimiters, leading zeros, quoted multiline text, and UTF-16 exports', async () => {
  const text = 'sep=;\r\n\r\nJob ID;Notes\r\n000123;"one; two\nthree"\r\n000124;"=HYPERLINK(""https://example.invalid"",""x"")"\r\n';
  const result = await analyzeAgentSpreadsheet(upload(Buffer.from(text), 'records.csv'));
  assert.equal(result.coverage.totalRows, 3);
  assert.equal(result.coverage.sheets[0].firstRow, 3);
  assert.equal(result.coverage.sheets[0].lastRow, 6);
  assert.equal(result.coverage.sheets[0].rowNumbering, 'source-lines');
  assert.match(result.text, /A4="000123"/);
  assert.match(result.text, /B4="one; two\\nthree"/);
  assert(result.text.includes(JSON.stringify('=HYPERLINK("https://example.invalid","x")')));
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Job ID\tNotes\n000042\tUnicode — kept', 'utf16le')]);
  const unicode = await analyzeAgentSpreadsheet(upload(utf16, 'records.csv'));
  assert.match(unicode.text, /A2="000042"/);
  assert.match(unicode.text, /Unicode — kept/);
  await assert.rejects(analyzeAgentSpreadsheet(upload(Buffer.from('Name,Note\nA,"unfinished'), 'bad.csv')), /unfinished quoted field/);
});

test('oversized rows, extraction text, and chunk budgets reject without a partial preview', async () => {
  await assert.rejects(
    analyzeAgentSpreadsheet(upload(bytes(workbook([['Job ID', 'Notes'], ['JOB-A', 'x'.repeat(3400)]])))),
    error => error.code === 'agent_spreadsheet_row_too_large' && error.statusCode === 422,
  );
  const file = upload(bytes(workbook([['Job ID', 'Notes'], ...Array.from({ length: 80 }, (_, i) => [`JOB-${i}`, `Details for job ${i}.`])])));
  await assert.rejects(analyzeAgentSpreadsheet(file, { maximumChunks: 1 }), error => error.code === 'agent_spreadsheet_chunk_limit');
  await assert.rejects(analyzeAgentSpreadsheet(file, { maximumTextCharacters: 50 }), error => error.code === 'agent_spreadsheet_text_limit');
  await assert.rejects(analyzeAgentSpreadsheet(upload(Buffer.alloc(0))), error => error.code === 'agent_spreadsheet_empty');
  await assert.rejects(analyzeAgentSpreadsheet(upload(Buffer.alloc(agentSpreadsheetLimits.maximumBytes + 1))), error => error.statusCode === 413);
});

test('invalid, protected, forged, and highly expanded workbooks fail before successful extraction', async () => {
  await assert.rejects(analyzeAgentSpreadsheet(upload(Buffer.from('not an XLSX'))), error => error.code === 'agent_spreadsheet_invalid');
  await assert.rejects(analyzeAgentSpreadsheet(upload(Buffer.from('not an XLS'), 'older.xls')), /not a binary Excel workbook/);
  await assert.rejects(analyzeAgentSpreadsheet(upload(bytes(workbook([['Only header']]), 'xlsx'), 'older.xls')), /not a binary Excel workbook/);
  const valid = bytes(workbook([['Job ID', 'Notes'], ['JOB-A', 'Ordinary workbook']]));
  const forged = Buffer.from(valid);
  forged.writeUInt16LE(0, forged.length - 22 + 8);
  forged.writeUInt16LE(0, forged.length - 22 + 10);
  await assert.rejects(analyzeAgentSpreadsheet(upload(forged)), error => error.code === 'agent_spreadsheet_invalid');
  const encryptedFlag = Buffer.from(valid);
  const directory = encryptedFlag.indexOf(Buffer.from('504b0102', 'hex'));
  encryptedFlag.writeUInt16LE(encryptedFlag.readUInt16LE(directory + 8) | 1, directory + 8);
  await assert.rejects(analyzeAgentSpreadsheet(upload(encryptedFlag)), /encrypted/);
  const archive = await JSZip.loadAsync(valid);
  archive.file('xl/sharedStrings.xml', 'A'.repeat(8 * 1024 * 1024 + 1));
  const bomb = await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  assert(bomb.length < 50_000);
  await assert.rejects(analyzeAgentSpreadsheet(upload(bomb)), error => error.code === 'agent_spreadsheet_expansion_limit');
});
