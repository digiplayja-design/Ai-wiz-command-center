import { Worker } from 'node:worker_threads';

export const agentSpreadsheetLimits = Object.freeze({
  maximumBytes: 10 * 1024 * 1024,
  maximumChunks: 250,
  maximumChunkCharacters: 3200,
  maximumTextCharacters: 750_000,
  maximumSheets: 100,
  maximumRows: 20_000,
  maximumCells: 200_000,
});

const extensions = new Set(['xlsx', 'xls', 'csv']);
let activeWorkers = 0;

function spreadsheetExtension(file) {
  const named = String(file?.originalname ?? file?.fileName ?? file?.filename ?? '')
    .toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return named || String(file?.extension ?? '').toLowerCase().replace(/^\./, '');
}

// Mobile multipart requests often use application/octet-stream. The filename
// selects a parser; the worker still validates the actual bytes independently.
export function isAgentSpreadsheetFile(file) {
  return extensions.has(spreadsheetExtension(file));
}

function failure(message, code = 'agent_spreadsheet_invalid', statusCode = 422) {
  return Object.assign(new Error(message), { code, statusCode });
}

function boundedOption(value, maximum, name) {
  if (value == null) return maximum;
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw failure(`Invalid spreadsheet ${name} limit.`, 'agent_spreadsheet_configuration', 500);
  }
  return value;
}

/**
 * Build a complete, deterministic, review-only spreadsheet memory preview.
 * No database access, external requests, source retention, or model call occurs.
 * A rejected workbook never returns a partially covered set of suggestions.
 */
export async function analyzeAgentSpreadsheet(file, {
  sourceIndex = 0,
  maximumChunks,
  maximumTextCharacters,
} = {}) {
  const extension = spreadsheetExtension(file);
  if (!extensions.has(extension)) {
    throw failure('Choose an Excel XLSX, Excel XLS, or CSV workbook.', 'agent_spreadsheet_type_unsupported', 400);
  }
  const buffer = file?.buffer;
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw failure('The spreadsheet is empty. Choose a nonempty workbook.', 'agent_spreadsheet_empty', 400);
  }
  if (buffer.length > agentSpreadsheetLimits.maximumBytes) {
    throw failure('Choose a spreadsheet no larger than 10 MB.', 'agent_spreadsheet_too_large', 413);
  }
  if (!Number.isInteger(sourceIndex) || sourceIndex < 0) {
    throw failure('Invalid spreadsheet source index.', 'agent_spreadsheet_configuration', 500);
  }
  const limits = {
    ...agentSpreadsheetLimits,
    maximumChunks: boundedOption(maximumChunks, agentSpreadsheetLimits.maximumChunks, 'memory chunk'),
    maximumTextCharacters: boundedOption(maximumTextCharacters, agentSpreadsheetLimits.maximumTextCharacters, 'text'),
  };
  if (activeWorkers >= 2) {
    throw failure('Spreadsheet processing is busy. Please try again in a moment.', 'agent_spreadsheet_busy', 429);
  }

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./agent_spreadsheet_memory_worker.mjs', import.meta.url), {
      workerData: { bytes: buffer, extension, sourceIndex, limits },
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
    });
    activeWorkers++;
    let settled = false;
    worker.once('exit', () => { activeWorkers--; });
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Wait for release before allowing a following file to claim this slot.
      void worker.terminate().then(
        () => error ? reject(error) : resolve(result),
        () => reject(error || failure('The spreadsheet could not be read. Try a smaller workbook.')),
      );
    };
    const timer = setTimeout(() => finish(failure(
      'This spreadsheet took too long to read. Split it into smaller workbooks and try again.',
      'agent_spreadsheet_timeout',
    )), 20_000);
    worker.once('message', message => message?.ok
      ? finish(null, message.result)
      : finish(failure(
        message?.message || 'The spreadsheet could not be read. Unlock it or export it again.',
        message?.code || 'agent_spreadsheet_invalid',
        message?.statusCode || 422,
      )));
    worker.once('error', () => finish(failure('The spreadsheet could not be read within the processing limit. Try a smaller workbook.')));
    worker.once('exit', () => {
      if (!settled) finish(failure('Spreadsheet processing stopped before completion. Try a smaller workbook.'));
    });
  });
}
