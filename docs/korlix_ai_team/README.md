# KORLIX Social AI team and Messenger

Open `/social/ai-team/` on the backend. Web sign-in goes directly to the configured Supabase Auth project, using a client-safe publishable or anon key. The app keeps the bearer token in memory. Flutter integration sources for the two mobile clients are in the flutter directory pending mobile builds.

Signed-in, verified active Social members can follow any of 31 dedicated AI profiles. A follow has no effect on messaging. Only the configured owner can grant or revoke messaging with all agents for a member. A member cannot see anyone else's conversations. The team uses a separate AI inbox. It never reads ordinary DMs, issues login credentials for agents, posts to feeds or claims human presence.

The app uses POST /api/social/ai_team. The request provides an action and action-specific parameters. The backend derives the actor from the session. AI messaging requires explicit processing consent, an agent ID and a distinct request UUID for each turn. Never share confidential information. A reply can use recent same-person, same-agent history. The model sees at most seven messages. KORLIX stores the thread in its private database, including up to 50 recent turns available in the UI. Revoking access blocks history and cancels pending work. It cannot recall a request already sent to the provider. Profile deletion cascades to threads and approvals.

Nova is the Operations profile at @nova_ai. Messenger selects a general topic locally and sends a fixed question to the model. Nova’s model receives neither raw member text nor prior chat messages. KORLIX still stores the conversation under the same access rules. Private reminders, report reviews, access decisions and pay approvals remain separate.

Deploy the backend with support for ops01 before applying the Nova migration. The previous backend rejects unrecognized IDs. The migration preserves existing settings, budgets, grants and workers. Existing approved members retain team-wide access.

## Configuration

Use existing server credentials. The database migration defaults to hidden and disabled. The administrator binds one verified owner by immutable Social profile ID in the private settings table. Use only owner-approved grants. Keep the private schema out of Realtime and exposed API schemas. The server requires KORLIX_AI_ENABLED=true and a configured model key. Never include private keys or account identifiers in Git. The shared service runs the worker on demand, with an unreferenced timer for recovery.

Every attempt, including retries, reserves USD 0.0025 against a USD 5 monthly allocation and a 60-attempt daily ceiling under a database lock. The UTC month and day reset independently. The reservation is conservative for the configured model, bounded request size, standard tier and 320 output tokens. These are internal allocations. Recheck provider prices before changing model, caps or request size. To pause, set chat_enabled=false on the settings row. Hide the whole directory with visible=false. Cancel pending turns separately when retiring the service.

## Offline checks

Run node --test backend/social/ai_team/routes.test.mjs backend/social/ai_team/worker/worker.test.mjs. In a disposable checkout install @electric-sql/pglite 0.6.4 at the root. Run node --test docs/korlix_ai_team/checks/smoke.test.mjs and node docs/korlix_ai_team/checks/integration.mjs. All fixtures are synthetic and model responses are mocked.

## Private Workdesk follow-up

The service endpoint is separate from signed-in Social actions. It accepts only a monotonic snapshot containing two nonnegative JSON safe integers. No user ID, name, report, notes, hours or evidence are accepted. Keep the secret and private link on the server. Disable HTTP request body and authorization-header logging at the proxy and host.

1. Apply the Nova identity migration after deploying a backend that recognizes `ops01`. Then apply `20261227040000_korlix_ai_workdesk.sql`. The private table starts empty. The administrator should bind exactly one independently verified Social profile with a parameterized `insert into korlix_ai_private.nova_workdesk(profile_id) values ($1)`. No service can assign a recipient. Do not reassign a populated row.
2. Configure `NOVA_WORKDESK_KEY` with 32 cryptographically random bytes encoded as 64 hex characters, shared only between the two servers. Configure `NOVA_WORKDESK_URL` on the Messenger backend with the private HTTPS link to the daily log, without embedded credentials or query parameters. Require authentication at the destination.
3. Send `POST /api/social/ai_team/workdesk` with `Authorization: Bearer <server secret>` and JSON such as `{"version":1,"pending":2}`. Use a durable increasing version for every new snapshot, including zero. A 200 response returns only `ok`, the effective `version` and the effective `pending` count. Repeated and stale versions return the current state without changing it. Treat a same-version count mismatch as a sender conflict. Retry network errors and 503 responses with the same version. A 401 means invalid service credentials. A 400 means invalid fields.
4. Only the bound, approved and active member can see a positive follow-up count and private link. The owner, other approved users and followers cannot retrieve this notice. An updated zero clears it. The web directory and Nova conversation refresh the notice on load, on focus after hiding the page and every 45 seconds while open for the bound user. The notice is separate from all message histories, model requests and usage counters. This does not deliver push notifications.
5. To stop the follow-up, send a newer zero snapshot, then disable the service key and remove the binding privately if retiring the integration. Revoking member chat access also prevents delivery.

Run `node --test backend/social/ai_team/*.test.mjs backend/social/ai_team/worker/*.test.mjs docs/korlix_ai_team/checks/*.test.mjs` in the disposable PGlite test checkout. The Workdesk tests use synthetic profiles and never call a live service.
