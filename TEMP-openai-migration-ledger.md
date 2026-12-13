# Korlix model upgrade decisions

December 12, 2026

The requested scope covers Korlix AI and Brain+Voice. Reuse the server credential. Keep the existing maximum reasoning setting. Make GPT-Live available to customers after checking session setup, metering and cleanup. Keep established account permissions and subscription allowances. App publishing and new subscription products sit outside this change.

## Model Selection

| Workload | Selected route | Compatibility and verification |
| --- | --- | --- |
| Hub chat, including search | Responses, GPT-6.3 Astra by default | The chat picker also allows GPT-6.2 Sol, GPT-6.1 Terra and GPT-6 Luna. Search retries retain the selected profile. See chat_quality.test.cjs. |
| Document and image analysis | Responses with the selected profile | Default Astra for omitted choices. Camera Ask requests Terra. See model_upgrade.test.mjs. |
| Hub writing, specialized tools and planning | Shared Astra policy on existing endpoints | Existing schemas, auth, search and tool boundaries remain in force. Run affected feature suites. |
| Brain Deep Think, streaming and complete | Responses, same four choices | Verify model and effort by protocol. Keep the previously shipped Sol and Astra protocols. See brain_voice.test.mjs and brain_voice_stream.test.mjs. |
| Rici with memory and actions | Realtime 2.1 with low effort | Keep established tools, agent gates and interruption behavior. |
| Simultaneous listening and speaking | GPT-Live 1.1 WebRTC, optional Sol 6.2 delegation with low effort | New explicit conversation mode. Time-based usage requires a verified reservation and cleanup. No account tools. |
| Pictures, edits and logos | Existing Image 2.6 Sunburst | Preserve xhigh image settings and editing inputs. See picture_studio and logo_studio suites. |
| Transcription, short speech, video, embeddings and moderation | Existing specialist endpoints | Preserve supported input and output formats. The reasoning selection does not override these endpoints. |

Astra retains the maximum-quality default. Sol, Terra and Luna are explicit choices for everyday work, visual reasoning and lighter workloads. Maximum effort can add latency and cost. The Live path delegates only when needed. No new pricing, credits or recurring billing configuration.

## Instruction File Naming

Existing repository instructions and filenames remain unchanged.

## Migrate from Chat Completions to the Responses API

The main reasoning and multimodal routes already use Responses. Keep specialized completion callers with their existing schemas and adapters. This change updates model IDs and supported parameters in place. Protocol replacement for unrelated tools would need its own acceptance tests.

## Streaming

Keep incremental Brain answers, stop on an unexpected model and preserve non-streaming requests. Keep the existing completion and schema validation checks for single-result workflows. A failed generation must not be presented as a valid answer.

## WebSocket Mode

The request-response paths remain HTTP, including streamed responses. Real-time voice uses WebRTC. A new long-lived Responses connection adds no required behavior. New GPT-Live calls are explicit. Avoid replaying a failed call on ambiguous network errors. A server lease expires abandoned calls.

## Data Privacy and Residency

### Zero Data Retention

Preserve existing project settings. No zero-data-retention guarantee is assumed. New Live sessions, Brain reasoning and attachment analysis use store=false. Keep credentials on the backend. The new lease stores call identifiers and timing only, with row security and service-role access. No audio or transcripts are stored by the lease. Existing product history and consent remain separate.

### Data Residency

Use the existing provider endpoint and project. No region change or new residency representation. Organization-level retention and residency settings require separate administrative verification.

## Processing Tiers

Keep standard project defaults and existing rate limits. No priority, flex, batch, reserved capacity or regional processing override. Interactive calls require synchronous delivery. No throughput or price guarantee is implied.

## Prompt Caching

### Prompt Cache Keys

Keep the existing stable instruction prefix. No new user-derived keys or key partitioning.

### Extended Cache Retention for Earlier Models

No retention request changes. Legacy contracts continue under their existing defaults.

### Explicit Cache Breakpoints for GPT-5.6 and Later

No additional breakpoints or explicit-only mode. The upgrade does not change the ordering of user or tool content.

### Prompt Cache Diagnostics

No cache performance claim. Compare provider usage on comparable requests before considering any later cache tuning.

## State Management

Keep history and memory in Korlix. Continue sending bounded context on stateless requests. Preserve ordering and ownership. No new stored-response chaining, encrypted reasoning replay, or cross-account state.

### Instruction Persistence Gotcha

Supply instructions on each request or session as required by the existing transport. The selection remains fixed during a Brain session. A new session negotiates its profile again.

## Reasoning

### Encrypted Reasoning Items

No newly persisted or reconstructed reasoning. Existing structured tool items keep their original representation.

### Reasoning Effort

Four explicit text profiles use max. Existing Realtime and GPT-Live delegation use low for speech latency. The Live voice engine has its own configuration. Reject unknown selectors and unexpected model identities.

### Reasoning Preservation

Use the existing per-turn history and bounded context. Legacy clients receive the model they acknowledge. No invisible substitution for another selected model.

### Reasoning Summaries and Tool-Call Preambles

Keep existing progress and voice UI. Expose final text and established tool results only. No new private reasoning or preamble display.

## Verbosity

Preserve writing instructions and existing product-specific formats. Use brief spoken replies and concise delegated results. Keep the provider's normal text verbosity.

## Maximum Output Tokens

Preserve established text budgets, including 32,768 tokens in the shared Astra adapter and 24,000 for Deep Think. Live delegation caps the combined reasoning and output budget at 4,096 for a brief spoken answer. Incomplete results are failures.

## Assistant Message Phases

Existing workflows preserve their supported phases. Keep voice status, transcript fragments and completed answers separate. Transcript fragments can count speaker changes but never trigger account actions in the GPT-Live client.

## Context Compaction

Keep bounded conversation history and provider-managed live context. No new compaction storage, encrypted summary replay or history rewriting.

## Structured Outputs

Keep strict schemas for features that require them. Existing parsers validate completed output. Ordinary conversation stays free form.

## Tools

### Tool Choice

Preserve existing automatic and restricted tool policies. GPT-Live delegation has no account tools. Rici memory and actions stay on the established route.

### Tool Search and Additional Tools

Keep the existing per-route tool lists. No additional discovery surface, search index or cache prefix changes.

### Parallel Tool Calls

Preserve ordering for actions, confirmations and usage accounting. No new concurrent account actions.

### Programmatic Tool Calling

No new code execution, programmatic tool loop or permission changes. The Live delegate returns speech-ready text only.

### Model-Aligned Tool Interfaces

Use existing typed tools and the WebRTC event contract. No repository search or tool redesign required for this model selection.

## Outcome

1. Apply the additive call-binding migration before the backend. It retains the old call ID format and adds a guarded Live ID. The database tests exercise service isolation, paid seconds, duplicate closure and ownership.
2. Deploy the backend. Check /api/health, /api/live-convo/health and /api/brain-voice/health. Model discovery is metadata only. GPT-Live requires Live and Sol visibility plus active voice configuration. Brain also requires its billing service.
3. Build both updated clients. Validate sign-in, live provider audio, interruption, final balances and background shutdown on devices before store release. Existing installs keep their negotiated voice modes.
4. For rollback, drain active calls and redeploy the prior server. Keep the compatible database extension until all outstanding sessions are closed.

Local evidence includes 529 focused backend checks, 138 container checks, 345 Brain client tests and 23 focused hub client tests. Provider contracts use fixtures. Both runs of the broader hub Flutter suite had the same 70 unrelated failures. The broader backend suite has existing database, repository-history and scheduling failures. A CRM source-order assertion and an intermittent advertising fixture passed on rerun. Store builds and customer-device calls are separate acceptance gates.

References include the [model catalog](https://developers.openai.com/api/docs/models), [WebRTC connection guide](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live) and [GPT-Live session guide](https://developers.openai.com/api/docs/guides/live-conversations).
