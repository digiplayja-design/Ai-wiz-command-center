# Private Temporal pilot

An operator can run a local test in the deployed Linux container with `cd /opt/temporal_pilot && npm test`. This test uses fake activities. No application credentials, inbox or model calls are required. For a fresh Linux x64 checkout run `npm ci --ignore-scripts`, `node install-cli.mjs` and `node compile.mjs` in this directory before testing.

The exported `runPrivateReview({roles, dispatch})` starts an in-memory, loopback-only Temporal development server, creates a fresh task queue, and disposes of both workers and the service after one run. The first role must return the ordered list of the other four roles. A second SDK worker replays the coordinator receipt and handles the remaining steps. The worker instances share one operator process. History replay does not execute activities. No public route, trigger, or startup hook is added.

An authorized private caller supplies five unique role strings and an asynchronous dispatcher. It must enforce identity, durable per-step claims, cost limits and one-attempt provider calls before performing any work. It returns a role, flagged and stop booleans, and the coordinator's route. Temporal records only indexes, booleans and workflow control data. A checkpoint resumes a private review and cannot authorize an external action.

Use only for private testing. A process or container restart discards this development server's history. Persistent service operation needs a separate, appropriately secured Temporal deployment and a durable worker design.
