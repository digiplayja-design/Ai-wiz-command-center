import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {
  korlixAgentRuntimeMemories,
  korlixAgentRuntimeView,
} from '../korlix_live_convo_agents.js';

const serverSource = readFileSync(new URL('../server.js', import.meta.url), 'utf8');

function section(startMarker, endMarker) {
  const start = serverSource.indexOf(startMarker);
  const end = serverSource.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `Production section missing: ${startMarker}`);
  return serverSource.slice(start, end);
}

test('production session composition preserves complete bounded memory and trailing rules after JSON expansion', async () => {
  // A valid maximum-length training field can double when JSON-encoded.
  // These synthetic records previously produced a runtime over 90k characters,
  // exposing the final composition slice even though memory itself was bounded.
  const profile = {
    id: 'custom_nova_bounds', name: 'Synthetic NOVA', active: true,
    memoryEnabled: true, toolIds: ['general_chat', 'memory'],
    mission: 'M'.repeat(2400), trainingInstructions: '\\'.repeat(12000),
  };
  const memories = Array.from({ length: 100 }, (_, index) => ({
    id: `synthetic-${index}`, agentId: profile.id, kind: 'fact', active: true,
    label: `label ${String(index).padStart(3, '0')}${'x'.repeat(100)}`,
    content: `${index}:${'v'.repeat(3200)}`,
    tags: Array.from({ length: 12 }, (_, tag) => `${tag}${'t'.repeat(46)}`),
    importance: 3,
  }));
  const baseInstructions = 'Synthetic base voice rules must remain intact.';
  let selected = [];
  let selectionOptions;
  const functions = vm.runInNewContext([
    section('function korlixLiveConvoAgentTextV1(', 'function korlixLiveConvoAgentRequestIdV1('),
    section('async function korlixLiveConvoBuildAgentRuntimeV1(', '\nfunction korlixLiveConvoAgentInstructionsV1('),
    section('function korlixLiveConvoAgentInstructionsV1(', '\nasync function korlixLiveConvoAttachAgentSessionV1('),
    '({ build: korlixLiveConvoBuildAgentRuntimeV1, compose: korlixLiveConvoAgentInstructionsV1 })',
  ].join('\n'), {
    korlixAgentRuntimeView,
    korlixLiveConvoAgentPersistenceClientV1: () => ({}),
    korlixAgentLoadProfileV1: async () => profile,
    korlixAgentLoadRuntimeMemoriesV1: async options => {
      selectionOptions = options;
      selected = korlixAgentRuntimeMemories(memories, options);
      return selected;
    },
    korlixLiveConvoAgentModelProofV1: () => ({}),
    korlixLiveConvoInstructionsV1: () => baseInstructions,
  }, { filename: 'production-nova-runtime-composition.js', timeout: 1000 });

  const runtime = await functions.build({
    user: { id: 'synthetic-owner' }, agentId: profile.id,
    characterName: 'Nova', language: 'English',
  });
  assert.equal(selectionOptions.maximumItems, 100);
  assert.equal(selectionOptions.maximumCharacters, 64000);
  assert.ok(selected.length > 0 && selected.length < memories.length);
  assert.equal(runtime.memoryCount, selected.length);

  const memoryLines = runtime.instructions.split('\n').filter(line => /^\d+\. \{/.test(line));
  assert.ok(memoryLines.reduce((sum, line) => sum + line.length + 1, 0) <= 64000);
  const serializedMemories = memoryLines.map(line => JSON.parse(line.replace(/^\d+\.\s*/, '')));
  assert.deepEqual(serializedMemories.map(memory => memory.content), selected.map(memory => memory.content));
  assert.ok(runtime.instructions.length > 90000, 'The fixture must cross the former final slice boundary');
  assert.ok(runtime.instructions.indexOf('# Tool Boundary') > 90000);

  const sessionInstructions = functions.compose({ korlixLiveConvoAgentRuntime: runtime });
  assert.equal(sessionInstructions, `${baseInstructions}\n\n${runtime.instructions}`);
  assert.match(sessionInstructions, /# Tool Boundary\nAuthorized tool IDs: general_chat, memory/);
  assert.match(sessionInstructions, /# Conversation Style\nSpeak in English/);
  assert.ok(sessionInstructions.endsWith(runtime.instructions.slice(-200)), 'The final rules must survive composition');
});
