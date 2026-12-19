# Cloudflare Workers + D1 (isolated deployment)

This is a separate runtime target for POMP NET CLOUD. It does not touch the legacy POMP NET panel, its Worker, routes, DNS, or D1 database.

## Resources to create
- Worker: `pomp-net-cloud`
- D1 database: `pomp-net-cloud-db`

Do not reuse the legacy panel's database, Worker, domain, or credentials.

## Configure
1. Create a new D1 database named `pomp-net-cloud-db` in Cloudflare.
2. Copy its database ID into `wrangler.toml`, replacing the placeholder.
3. Add a Worker secret named `OWNER_BOOTSTRAP_KEY` with a long random value. Never commit it.
4. Apply the migration in `migrations/0001_init.sql`.
5. Deploy this Worker with the `public/` directory as static assets.

## Local validation / deploy
Requires Node.js 20+ and Wrangler. From this repository:
```sh
npm install
npx wrangler d1 migrations apply pomp-net-cloud-db --remote
npx wrangler secret put OWNER_BOOTSTRAP_KEY
npx wrangler deploy
```

The first account signup must include the bootstrap key. Keep it private and do not send it in chat.

## Honest capability boundary
This port provides the existing account, session, project and service-record APIs on Workers + D1. It does NOT run builds or provision actual compute, managed databases, volumes, domains, logs, metrics, or backups. The deploy API intentionally returns HTTP 503 until a real provider/build adapter is implemented and tested. Free end-user access does not make Cloudflare resource usage unlimited or guarantee every workload fits its free limits.
