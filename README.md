# POMP NET CLOUD

An independent, Persian-first cloud control panel with its own POMP NET identity.

## Permanent free-access policy
- End-user access to this panel is free permanently.
- No payment gateway, paid plan, subscription, invoice, or billing module is included.
- This is a software-access policy, not a promise that compute, storage, domains, or third-party infrastructure cost nothing. The platform operator must fund any provider resources used.

## Implemented in this version
- Account registration and login with bcrypt password hashing
- Server-side sessions persisted in SQLite
- First account requires a separate owner bootstrap key; later accounts are regular members
- Create and delete projects
- Add and remove application, database, worker and storage service records
- Authenticated API, ownership checks, rate-limited authentication
- Health and capability endpoints
- Responsive Persian RTL dashboard

## Not implemented yet
Real build pipelines, live deployments, managed databases, custom domains, secret injection, volumes, object storage, logs, metrics, backups, team permissions and provider OAuth/API operations. Service entries are records only; they are not running workloads. The dashboard explicitly reports that infrastructure is not connected. Deploy requests return HTTP 503 rather than claiming success.

## Run locally
Requires Node.js 20+.

```bash
cp .env.example .env
npm install
npm start
```

Open `http://localhost:3000`.

Set a random `SESSION_SECRET` of at least 32 characters and a separate strong `OWNER_BOOTSTRAP_KEY` before production. The first account must submit that bootstrap key to become owner; do not share it. Set `DATA_DIR` to a persistent disk path (for example `/data`) so the database and sessions survive restarts.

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
