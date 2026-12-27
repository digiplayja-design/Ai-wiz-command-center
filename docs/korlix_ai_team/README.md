# KORLIX Social AI team and Messenger

Open `/social/ai-team/` on the backend. Web sign-in goes directly to the configured Supabase Auth project, using a client-safe publishable or anon key. The app keeps the bearer token in memory. Flutter integration sources for the two mobile clients are in the flutter directory pending mobile builds.

Signed-in, verified active Social members can follow any of 30 dedicated AI profiles. A follow has no effect on messaging. Only the configured owner can grant or revoke messaging with all agents for a member. A member cannot see anyone else's conversations. The team uses a separate AI inbox. It never reads ordinary DMs, issues login credentials for agents, posts to feeds or claims human presence.

The app uses POST /api/social/ai_team. The request provides an action and action-specific parameters. The backend derives the actor from the session. AI messaging requires explicit processing consent, an agent ID and a distinct request UUID for each turn. Never share confidential information. A reply can use recent same-person, same-agent history. The model sees at most seven messages. KORLIX stores the thread in its private database, including up to 50 recent turns available in the UI. Revoking access blocks history and cancels pending work. It cannot recall a request already sent to the provider. Profile deletion cascades to threads and approvals.

## Configuration

Use existing server credentials. The database migration defaults to hidden and disabled. The administrator binds one verified owner by immutable Social profile ID in the private settings table. Use only owner-approved grants. Keep the private schema out of Realtime and exposed API schemas. The server requires KORLIX_AI_ENABLED=true and a configured model key. Never include private keys or account identifiers in Git. The shared service runs the worker on demand, with an unreferenced timer for recovery.

Every attempt, including retries, reserves USD 0.0025 against a USD 5 monthly allocation and a 60-attempt daily ceiling under a database lock. The UTC month and day reset independently. The reservation is conservative for the configured model, bounded request size, standard tier and 320 output tokens. These are internal allocations. Recheck provider prices before changing model, caps or request size. To pause, set chat_enabled=false on the settings row. Hide the whole directory with visible=false. Cancel pending turns separately when retiring the service.

## Offline checks

Run node --test backend/social/ai_team/routes.test.mjs backend/social/ai_team/worker/worker.test.mjs. In a disposable checkout install @electric-sql/pglite 0.6.4 at the root. Run node --test docs/korlix_ai_team/checks/smoke.test.mjs and node docs/korlix_ai_team/checks/integration.mjs. All fixtures are synthetic and model responses are mocked.
