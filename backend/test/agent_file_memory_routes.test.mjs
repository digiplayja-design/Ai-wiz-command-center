import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { startAgentFileHarness } from './helpers/agent_file_memory_harness.mjs';

function workbook({ bookType = 'xlsx', rows = 3, notes = 'Synthetic note' } = {}) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['Summary', 'Count'], ['Detail records', rows],
  ]), 'Summary');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['JOB ID', 'ASSET ID', 'Notes'],
    ...Array.from({ length: rows }, (_, index) => [`JOB-${String(index + 1).padStart(6, '0')}`, `ASSET-${index + 1}`, `${notes} ${index + 1}`]),
  ]), 'Details');
  return { name: `synthetic.${bookType}`, buffer: XLSX.write(book, { type: 'buffer', bookType }) };
}

test('real multipart XLSX preview preserves every worksheet and more than twenty chunks without an AI key', async t => {
  const harness = await startAgentFileHarness(); t.after(harness.close);
  const response = await harness.upload([workbook({ rows: 230, notes: 'Detailed synthetic field note. '.repeat(10) })]);
  assert.equal(response.status, 200, response.body.error);
  const preview = response.body;
  assert.equal(preview.requiresApproval, true);
  assert.equal(preview.autoSaved, false);
  assert.equal(preview.sourceRetention.storedByKorlix, false);
  assert.equal(preview.spreadsheetCoverage[0].complete, true);
  assert.equal(preview.spreadsheetCoverage[0].sheetCount, 2);
  assert.equal(preview.spreadsheetCoverage[0].totalRows, 233);
  assert.ok(preview.suggestionCount > 20);
  assert.equal(preview.suggestions.length, preview.spreadsheetCoverage[0].chunkCount);
  assert.equal(preview.limits.maximumSuggestions, 250);
  const content = preview.suggestions.map(item => item.draft.content).join('\n');
  for (let row = 1; row <= 230; row++) {
    assert.ok(content.includes(`JOB-${String(row).padStart(6, '0')}`), `Missing synthetic row ${row}`);
  }
  for (const item of preview.suggestions) {
    assert.equal(item.draft.confirmed, false);
    assert.equal(item.selected, false);
    assert.ok(item.draft.content.length <= 4000);
    assert.ok(item.provenance.sheet);
    assert.ok(item.provenance.row);
    assert.match(item.provenance.sha256, /^[a-f0-9]{64}$/);
  }
  assert.equal(harness.state.providerCalls.length, 0);
  assert.equal(harness.state.writes, 0);
  assert.equal(harness.state.charged, 1);
  assert.deepEqual(harness.state.profileReads, [{ userId: 'owner-a', agentId: 'custom_nova' }]);
});

test('legacy XLS and UTF-16 CSV uploads pass the same real route and preserve identifiers', async t => {
  const harness = await startAgentFileHarness(); t.after(harness.close);
  for (const file of [workbook({ bookType: 'xls' }), {
    name: 'synthetic.csv', buffer: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('JOB ID,Notes\r\n00123,Inspection complete\r\n', 'utf16le')]),
  }]) {
    const response = await harness.upload([file]);
    assert.equal(response.status, 200, response.body.error);
    assert.ok(response.body.suggestions.length > 0);
    if (file.name.endsWith('csv')) assert.ok(response.body.suggestions.some(item => item.draft.content.includes('00123')));
  }
  assert.equal(harness.state.providerCalls.length, 0);
});

test('mixed uploads send only non-spreadsheet files to the model and keep original file provenance', async t => {
  const harness = await startAgentFileHarness({ apiKey: true }); t.after(harness.close);
  const response = await harness.upload([workbook(), { name: 'reference.txt', buffer: Buffer.from('Synthetic document fact.') }]);
  assert.equal(response.status, 200, response.body.error);
  assert.equal(harness.state.providerCalls.length, 1);
  const inputs = harness.state.providerCalls[0].input.flatMap(message => message.content);
  assert.deepEqual(Array.from(inputs.filter(item => item.type === 'input_file'), item => item.filename), ['reference.txt']);
  assert.ok(response.body.suggestions.some(item => item.provenance.sourceIndex === 0 && item.provenance.sheet === 'Details'));
  assert.ok(response.body.suggestions.some(item => item.provenance.sourceIndex === 1 && item.provenance.fileName === 'reference.txt'));
});

test('training gets extracted text from every sheet and still requires explicit publication', async t => {
  const harness = await startAgentFileHarness({ apiKey: true }); t.after(harness.close);
  const response = await harness.upload([workbook()], { mode: 'training' });
  assert.equal(response.status, 200, response.body.error);
  const inputs = harness.state.providerCalls[0].input.flatMap(message => message.content);
  assert.equal(inputs.some(item => item.type === 'input_file'), false);
  assert.ok(inputs.some(item => item.type === 'input_text' && item.text.includes('JOB-000003') && item.text.includes('Details')));
  assert.equal(response.body.spreadsheetCoverage[0].complete, true);
  assert.equal(response.body.requiresApproval, true);
  assert.equal(response.body.autoSaved, false);
  assert.equal(harness.state.writes, 0);
});

test('authentication, memory enablement and usage allowance remain enforced', async t => {
  const unauthenticated = await startAgentFileHarness(); t.after(unauthenticated.close);
  assert.equal((await unauthenticated.upload([workbook()], { auth: false })).status, 401);
  assert.equal(unauthenticated.state.profileReads.length, 0);
  const disabled = await startAgentFileHarness({ memoryEnabled: false }); t.after(disabled.close);
  assert.equal((await disabled.upload([workbook()])).status, 409);
  const allowance = await startAgentFileHarness({ allowed: false }); t.after(allowance.close);
  assert.equal((await allowance.upload([workbook()])).status, 429);
  assert.equal(disabled.state.charged + allowance.state.charged, 0);
});

test('invalid workbooks fail without charging, provider calls, or saving partial memories', async t => {
  const harness = await startAgentFileHarness(); t.after(harness.close);
  const response = await harness.upload([{ name: 'broken.xlsx', buffer: Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('not a workbook')]) }]);
  assert.ok(response.status >= 400 && response.status < 500);
  assert.equal(harness.state.charged, 0);
  assert.equal(harness.state.providerCalls.length, 0);
  assert.equal(harness.state.writes, 0);
});

test('aggregate import limits reject the whole preview instead of silently losing chunks', async t => {
  const harness = await startAgentFileHarness({
    analyzeSpreadsheet: async (_file, { sourceIndex }) => ({
      summary: 'Synthetic complete extraction.', text: 'Synthetic text.', coverage: { complete: true },
      suggestions: Array.from({ length: 130 }, (_, index) => ({
        content: `Synthetic record ${sourceIndex}:${index}`, label: `Record ${index}`, kind: 'fact',
        sourceIndex, sourceSheet: 'Details', sourceRow: String(index + 1),
      })),
    }),
  }); t.after(harness.close);
  const response = await harness.upload([workbook(), { ...workbook(), name: 'second.xlsx' }]);
  assert.equal(response.status, 413);
  assert.equal(response.body.code, 'agent_spreadsheet_import_too_large');
  assert.equal(harness.state.charged, 0);
  assert.equal(harness.state.writes, 0);
});
