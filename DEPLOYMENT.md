# USSE Turso + Cloudflare Worker Deployment Checklist

Quick reference for wiring up the files created in this repository.

## 1. Turso setup
```bash
turso auth login
turso group create usse-prn --location sin
turso group tokens create usse-prn --read-only   # -> Worker secret: TURSO_READ_TOKEN
turso auth api-tokens mint usse-github-actions    # -> GitHub secret: TURSO_API_TOKEN
```

## 2. Cloudflare setup
```bash
wrangler login
wrangler kv namespace create USSE_CONFIG          # -> put ID in worker/wrangler.toml & GitHub secret KV_NAMESPACE_ID
wrangler queues create prn-build-trigger
```

Create an R2 API token (Dashboard -> R2 -> Manage R2 API Tokens -> Object Read & Write on your bucket) for GitHub Actions.

## 3. Configure & deploy Worker
1. Edit `worker/wrangler.toml`:
   - Replace `<YOUR_KV_NAMESPACE_ID>` with your KV ID.
   - Optionally set `PUBLIC_AUTOCOMPLETE_URL` (e.g. `https://pub-<id>.r2.dev/public/autocomplete_dict.json`).
2. Upload secrets and deploy:
```bash
cd worker
npm install
npx wrangler secret put TURSO_READ_TOKEN
npx wrangler secret put GITHUB_DISPATCH_PAT       # Fine-grained PAT with Contents: Read & write on this repo
npx wrangler deploy
```
3. Attach the R2 event notification (triggers only when `_READY` is uploaded):
```bash
npx wrangler r2 bucket notification create <R2_BUCKET_NAME> \
  --event-type object-create \
  --queue prn-build-trigger \
  --prefix "raw-csvs/" \
  --suffix "_READY"
```

## 4. Configure GitHub Actions Secrets & Variables
**Secrets** (Repo -> Settings -> Secrets and variables -> Actions -> Secrets):
- `TURSO_API_TOKEN`
- `TURSO_GROUP_NAME` (`usse-prn`)
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `KV_NAMESPACE_ID`
- `R2_BUCKET_NAME`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`

**Variables** (same page -> Variables tab):
- `API_BASE_URL` (your deployed Worker URL, e.g. `https://usse-prn-api.<subdomain>.workers.dev`)
- `PUBLIC_R2_BASE_URL` (optional, e.g. `https://pub-<id>.r2.dev/public`)

## 5. Run first build & point `beta/` at the Worker
1. Upload `LR-Address-1.csv`, `LR-Address-2.csv`, `LR-Address-3.csv` to R2 `raw-csvs/`.
2. Drop an empty `_READY` file into `raw-csvs/` (or run the **Rebuild PRN Database (Turso)** workflow manually in GitHub Actions).
3. Update `DEFAULT_API_BASE_URL` in `beta/js/db.js` with your Worker URL.
4. Test `beta/` end-to-end before promoting the same change to root `index.html`.
