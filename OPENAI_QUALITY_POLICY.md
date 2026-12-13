# Korlix AI model policy

The backend controls provider selection. An omitted chat profile selects GPT-6.3 Astra. Main chat and file analysis may request one of four exact choices.

| Profile | Provider ID | Reasoning |
| --- | --- | --- |
| astra | gpt-6.3-astra | max |
| sol | gpt-6.2-sol | max |
| terra | gpt-6.1-terra | max |
| luna | gpt-6-luna | max |

Specialized text features keep the flagship default. The profile is separate from the older advisory Flutter quality headers. Keep the configured image workflow on GPT Image 2.6 Sunburst. Realtime 2.1 supplies regular conversation and supported tools. GPT-Live 1.1 is an explicit, metered, conversation-only mode. Brain+Voice acknowledges its reasoning model at session start and verifies each answer.

Keep API keys in server configuration. Never include them in clients, builds, committed files, logs or health responses. Catalog visibility describes the project metadata check. A successful request is needed to verify live inference.

See [migration decisions](TEMP-openai-migration-ledger.md) for protocols, validation and rollout.
