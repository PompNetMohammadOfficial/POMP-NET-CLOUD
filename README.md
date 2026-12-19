# POMP NET CLOUD

A standalone, Persian-first cloud control panel branded as **POMP NET CLOUD**. The platform is intended to remain free for its users: no paid plans, subscriptions, checkout or billing features.

## Working in this first version
- Account registration and login with bcrypt password hashing
- Server-side sessions persisted in SQLite
- First registered account becomes workspace owner
- Create and delete projects
- Add and remove application, database, worker and storage service records
- Responsive dark dashboard and health endpoint

## Run locally
Requires Node.js 20+.

```bash
cp .env.example .env
npm install
npm start
```

Open `http://localhost:3000`.

Set a long random `SESSION_SECRET` before exposing the app publicly. Set `DATA_DIR` to a persistent disk path (for example `/data`) so database and sessions survive restarts.

## Container deployment
Build with the included Dockerfile. Mount a persistent volume at `/data` and set:
- `NODE_ENV=production`
- `SESSION_SECRET` to a strong random secret
- `DATA_DIR=/data`

## Cloud integration status
The integration status endpoint is scaffolded. Actual infrastructure operations are deliberately **not faked**: deploy requests return an explicit unavailable response until a provider-specific adapter is implemented, reviewed and configured. Never put API tokens in source control; use the hosting platform's secret/environment-variable manager.

## Health check
`GET /api/health`

## Scope and next engineering stages
This is a functional foundation, not a complete cloud infrastructure provider yet. Build pipelines, live deployments, managed databases, domains, secrets management, logs, metrics, external OAuth connections and multi-tenant administration still need provider integrations, testing and a security review.


## Permanent free-use policy
POMP NET CLOUD will not charge its users. There are no paid tiers, subscriptions, payment checkout or billing module. This does not make third-party infrastructure free: hosting, compute, databases, domains and provider API usage may still incur costs for the platform operator, depending on the selected infrastructure provider.
