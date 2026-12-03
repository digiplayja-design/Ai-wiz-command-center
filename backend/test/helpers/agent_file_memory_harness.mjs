import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import express from 'express';
import { createDocumentUpload } from '../../document_upload.mjs';
import { analyzeAgentSpreadsheet, isAgentSpreadsheetFile } from '../../agent_spreadsheet_memory.mjs';

// Execute the production monolith's actual upload routes behind real multipart
// middleware, while replacing account/provider persistence with isolated doubles.
// No live account, model request, or application scheduler is started.
export async function startAgentFileHarness(options = {}) {
  const app = express();
  const state = { providerCalls: [], charged: 0, profileReads: [], writes: 0 };
  const source = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  const begin = source.indexOf('// KORLIX_AGENT_FILE_MEMORY_PREVIEW_BUILD131_V1_BEGIN');
  const end = source.indexOf('// KORLIX_AGENT_FILE_MEMORY_PREVIEW_BUILD131_V1_END', begin);
  if (begin < 0 || end < begin) throw Error('Production file route markers missing');
  const requireDocumentUploadUser = (req, res, next) => {
    if (req.headers.authorization !== 'Bearer synthetic-owner-a') {
      return res.status(401).json({ error: 'Sign in before uploading a document.' });
    }
    req.korlixDocumentUploadUser = { id: 'owner-a' };
    next();
  };
  const context = {
    app, Buffer, crypto, console,
    process: { env: options.apiKey ? { OPENAI_API_KEY: 'synthetic-test-key' } : {} },
    requireDocumentUploadUser,
    documentUpload: createDocumentUpload(),
    analyzeAgentSpreadsheet: options.analyzeSpreadsheet || analyzeAgentSpreadsheet,
    isAgentSpreadsheetFile,
    getKorlixUploadedFiles: req => req.files || [],
    korlixLiveConvoAgentRouteV1: (_fallback, handler) => async (req, res, next) => {
      try {
        await handler({ req, res, user: req.korlixDocumentUploadUser, client: {} });
      } catch (error) { next(error); }
    },
    korlixAgentLoadProfileV1: async ({ userId, agentId }) => {
      state.profileReads.push({ userId, agentId });
      if (agentId !== 'custom_nova') return null;
      return {
        id: agentId, name: 'Synthetic NOVA', mission: 'Answer questions about approved records.',
        memoryEnabled: options.memoryEnabled !== false,
        toolIds: ['memory', 'agent_training'], trainingInstructions: '',
      };
    },
    getOrCreateProfile: async () => ({ tier: 'pro' }),
    getOrCreateUsageCounter: async () => ({ owner: 'owner-a' }),
    checkUsageAllowed: () => ({ allowed: options.allowed !== false, reason: 'Allowance exhausted.' }),
    incrementUsage: async ({ creditsNeeded }) => { state.charged += creditsNeeded; return { used: state.charged }; },
    korlixAgentSaveMemoryV1: () => { state.writes++; throw Error('Preview must never write memory'); },
    CHAT_MODEL: 'synthetic-test-model',
    OpenAI: class OpenAI {},
    createTextResponse: async (_client, request) => {
      state.providerCalls.push(request);
      return { output_text: JSON.stringify(options.providerResult || {
        summary: 'Synthetic reference reviewed.',
        suggestions: [{ label: 'Reference', content: 'Synthetic document fact.', kind: 'fact', sourceIndex: 1 }],
        trainingDraft: 'Use the approved column labels when discussing these records.',
      }) };
    },
    extractKorlixResponseText: response => response.output_text,
  };
  vm.runInNewContext(source.slice(begin, end), context, { filename: 'production-agent-file-routes.js' });
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({
    error: error.message, code: error.code || 'test_error',
  }));
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  return {
    state,
    async upload(files, { mode = 'memory', auth = true, agentId = 'custom_nova' } = {}) {
      const form = new FormData();
      for (const file of files) form.append('files', new Blob([file.buffer], {
        type: file.mimeType || 'application/octet-stream',
      }), file.name);
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/live-convo/agents/${agentId}/${mode}-files/analyze`, {
        method: 'POST', headers: auth ? { authorization: 'Bearer synthetic-owner-a' } : {}, body: form,
      });
      return { status: response.status, body: await response.json() };
    },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}
