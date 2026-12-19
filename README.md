# POMP NET CLOUD

An independent, Persian-first cloud control panel with its own POMP NET identity.

## Permanent free-access policy
- End-user access to this panel is free permanently.
- No payment gateway, paid plan, subscription, invoice, or billing module is included.
- This is a software-access policy, not a promise that compute, storage, domains, or third-party infrastructure cost nothing. The platform operator must fund any provider resources used. Railway may require an active plan or payment method before it permits resource creation.

## Implemented in this version
- Account registration and login with bcrypt password hashing
- Server-side sessions persisted in SQLite
- First account requires a separate owner bootstrap key; later accounts are regular members
- Create and delete projects
- Add and remove application, database, worker and storage service records
- Authenticated API, ownership checks, rate-limited authentication
- Health and capability endpoints
- Responsive Persian RTL dashboard

## Railway provider integration (this branch)
- Uses Railway's official GraphQL Public API from the server only.
- Creates real Railway projects and resolves their production environment.
- Creates GitHub-backed services and can request a deployment for an existing connected service.
- Stores provider resource IDs alongside the local account/project records.
- Requires `RAILWAY_API_TOKEN` as a server-side environment secret. Never put it in browser code, Git, screenshots, or chat.
- Provider project/service creation is restricted to the owner account because all resources consume the platform operator's provider account.
- If the provider account is trial-expired or requires a plan, the API returns a clear plan-required error; the application does not fake a successful operation.

## Not implemented yet
Managed database provisioning, custom domains, secret-variable management UI, volumes, object storage, build/runtime logs, metrics, backups, team-level quotas and user-specific Railway OAuth. These features must be implemented and tested before the platform is advertised as a complete Railway replacement.

## Run locally
Requires Node.js 20+.

```bash
cp .env.example .env
npm install
npm start
```

Open `http://localhost:3000`.

Set a random `SESSION_SECRET` of at least 32 characters, a separate strong `OWNER_BOOTSTRAP_KEY`, and `RAILWAY_API_TOKEN` (created from Railway account token settings) before enabling real provider operations. Store the token only in the hosting provider's encrypted environment variables. The first account must submit that bootstrap key to become owner; do not share it. Set `DATA_DIR` to a persistent disk path (for example `/data`) so the database and sessions survive restarts.

## Container deployment
Build with the included Dockerfile. Mount a persistent volume at `/data` and set:
- `NODE_ENV=production`
- `SESSION_SECRET` to a strong random secret
- `OWNER_BOOTSTRAP_KEY` to a separate strong random secret
- `DATA_DIR=/data`

## Checks
- `npm test` runs API smoke tests for health, signup/login, project/service ownership and honest deploy-unavailable behavior.
- GitHub Actions runs the test suite on pushes and pull requests.

## Production warning
This is a tested-foundation target, not a complete cloud infrastructure provider. Do not expose public signup as a production multi-tenant service until email verification, password reset, CSRF protections, abuse controls, backups, and a provider integration have been completed and security-reviewed.
