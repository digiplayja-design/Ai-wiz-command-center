# Brain+Voice model contracts

New Deep Think sessions default to `astra-6.3-max-v1`. Other supported choices are `sol-6.2-max-v1`, `terra-6.1-max-v1` and `luna-6-max-v1`. Each contract selects one model at maximum reasoning. A client must verify that profile on session setup and streamed answers. Earlier profiles remain bound to their original models.

Use `rici-live-v1` for Realtime with memory. The separate `rici-duplex-v1` profile requires `X-Korlix-Voice-Engine: gpt-live-1.1` and an authenticated SDP request. It returns an SDP answer with the verified engine and the existing usage headers. Report cumulative usage with `voiceEngine` set to `gpt-live-1.1` every 12 seconds and on exit. Paid calls use server time. Keep the data channel open through `session.closed` or a bounded timeout. The server also ends expired and abandoned calls.

## Historical releases

# Live Conversation and Deep Think (build 9)

`rici-live-v1` uses native `gpt-realtime-2.1` / low speech-to-speech replies with Marin. Ordinary turns bypass both transcript completion and `/api/brain-voice/turn`; that endpoint only executes the live memory tool against its original item-bound user transcript. It never sends a Live turn to Sol. Account context loads at connection, and successful tool output enters the live conversation. Reconnect to pick up external account edits.

The native client binds each tool call to its triggering audio item, waits for the exact transcription only for saves, and preserves ownership, idempotency, allowance and durable acknowledgment checks. Tools cannot provide replacement memory text. Stop cancels pending starts and local media; already-authorized writes are not replayed. Live timing logs contain client-reported speech-stop-to-first-audio duration, with no transcripts or account IDs.

Deep Think remains `sol-6.1-max-v1` / `gpt-6.1-sol` / max. Installed Astra and Sol-only builds keep their existing contracts. The mode selector is disabled during an active conversation, with truthful labels and no silent fallback.

Diagnosis: three build-8 requests took 3,883 / 6,820 / 13,446 ms to first Sol text, while preparation took 47 / 64 / 82 ms. Native audio response latency must be measured on a signed-in device; tests establish routing, not a speed guarantee.

## Previous text-reasoning protocol

# KORLIX Brain+Voice: Sol 6.1 Max and spoken memory

Build 8 of the standalone `com.korlix.brain` app opts into `sol-6.1-max-v1` with
`x-korlix-brain-voice` on the existing authenticated, metered voice-session route.
Other KORLIX voice workspaces keep their existing model configuration.

The server disables Realtime automatic answers and tools. `gpt-transcribe`
transcribes committed microphone turns with Rici/KORLIX keyword guidance. The
native client submits completed user transcripts to `/api/brain-voice/turn`.
Ordinary answers use Responses `gpt-6.1-sol`, `reasoning.effort: max`, `store: false`.
There is no lower-model fallback. Realtime speaks the supplied answer through an
out-of-band response with no microphone-conversation context. The native app
checks the protocol and model/effort headers before enabling the microphone.

`Rici, remember this: <content>` authorizes an exact-content memory save under the
authenticated user's general agent. `Rici, remember this instruction: <content>`
saves a tagged style memory, available on the next reasoning turn and removable
in My Brain. No extra Brain Vault password or confirmation screen is required.
The bare command asks for the next utterance, expires after 60 seconds, and
accepts `cancel`/`never mind`. Quoted commands, negatives, and ordinary conversation
do not trigger writes. The assistant cannot call a memory-writing tool.

The existing persistence helper enforces account/agent ownership, memory-enabled
state, and confirmation. Source event IDs and deterministic memory keys make
duplicate transcript delivery idempotent. Success requires a returned persisted
memory ID. Fresh runtime memory/training is loaded before every reasoning turn
(100 memories / 48,000 characters, subject to the shared loader's limits).

Ephemeral session state is bound to a server-issued usage session and user ID.
Turns are serialized and bounded by existing session time/response limits.
Backend restarts require reconnect. Reasoning usage is recorded server-side even if
the phone disconnects, then combined with cumulative speech usage. The existing
database usage RPC and developer entitlement remain authoritative. No database
schema, secret, price, or general account password policy is changed.

Validation:

```sh
node --check backend/server.js
node --test backend/test/brain_voice.test.mjs backend/test/rici_pronunciation.test.cjs backend/test/k135z_agent_memory.test.cjs
node backend/test_korlix_live_convo_agents.mjs
```

The isolated tests use fixture provider/database responses. An authenticated
physical-device conversation remains necessary to verify provider access,
microphone/transcript accuracy, spoken readback, interruptions, and real saved
memory. Public health reports configuration, not a successful live model call.

## Rici identity and responsiveness (build 7)

Brain+Voice constructs a dedicated, stable Rici system prompt. Shared agent
training and approved memories arrive as lower-priority JSON account context;
custom names in another workspace no longer become a protected spoken alias in
this app. The shared profile and stored records are not modified.

Exact standalone connection/name checks (for example, “Rici, are you there?”)
return a fixed app phrase after session and allowance validation, with no
reasoning request. These replies identify `source: app_phrase`; they are not
represented as model output. Compound or substantive questions continue to use
`gpt-6-astra` with `reasoning.effort: max`. Pending voice-memory capture takes
precedence over quick replies. Usage, deduplication and ownership checks apply.

Observed pre-update build-6 first-text times were 2,234, 5,363 and 7,955 ms;
preparation was 50–59 ms. New timing logs include a content-free route label.
First-sentence speech starts without the previous 60-character minimum in build
7. These changes remove avoidable waits; they do not guarantee subsecond Astra
Max reasoning. Post-update device/audio timing must be checked separately.

## Sol migration (build 8)

The user requested GPT-6.1 Sol to reduce response delay. Build 8 selects
`gpt-6.1-sol` and keeps the previously requested `reasoning.effort: max`.
No paid processing-tier upgrade or automatic fallback is introduced. Rici's
Marin speech voice, identity prompt, account memory and direct saves are unchanged.

`astra-max-v1` stays mapped to `gpt-6-astra/max` for installed builds 3–7.
The protocol selects a frozen profile at authenticated session registration;
subsequent turn bodies cannot switch models. Response headers, each streamed
text event and the terminal result identify and verify the selected model.
Public health reports the default Sol profile and both supported protocols.
Timing logs include model and effort without transcripts or account context.

Tests cover interleaved Sol/Astra sessions, wrong-model stream rejection,
unsupported protocols, private reasoning suppression, usage and memory writes.
Live account availability, end-to-end speech timing and a same-prompt speed
comparison are separate checks; a passing fixture test does not establish them.

The startup `BRAIN_MODEL_ACCESS` log performs one non-generating model metadata
request with the existing server key. It never blocks startup or voice, sends
user context, logs credentials, or retries. `available` verifies model discovery
for that key, not successful inference, latency, quotas or audio delivery.
