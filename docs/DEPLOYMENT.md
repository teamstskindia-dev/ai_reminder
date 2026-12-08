# Remi — Environments, CI/CD and Deployment

## 1. Environments

| | Development (your machine) | Production |
|---|---|---|
| Database | **Local Postgres + pgvector** (`docker compose up -d postgres` → `localhost:5433`) | **Supabase** (project `ixccbfwnynjcmfsoibsx`, ap-northeast-2) |
| Backend config | `backend/.env` (git-ignored) | `/opt/remi/.env.production` on the VPS (chmod 600) |
| Backend runs | `npm run start:dev` or `docker compose up` | Hostinger VPS `194.238.16.75` (`srv1941414.hstgr.cloud`), Compose project `remi-prod` |
| Public API URL | `http://localhost:4000` | **none yet**: the API is private on the VPS (`127.0.0.1:4000`) until Remi has its own domain |
| Website / admin | `npm run dev` (3000 / 3001) | Vercel (two projects) |

**Supabase is production-only, and this is enforced in code.**

- The API refuses to boot with `NODE_ENV=development` or `test` against `*.supabase.co` / `*.supabase.com`
  (`backend/src/config/database-target.ts`).
- The Prisma CLI does the same (`backend/prisma.config.ts`).
- `ALLOW_REMOTE_DB_IN_DEV=true` is the deliberate escape hatch.

`backend/.env.production` (git-ignored) is the filled copy of the server file; `backend/.env.production.example` is
the committed template. Database credentials never go to GitHub.

## 2. Production topology on the shared VPS

The VPS also runs other projects (`tsk_group` in `/root/tsk_group`, `leogix-prod` in `/opt/leogix-backend`).
**Remi never touches their containers, networks, proxy or files.** It only manages its own Compose project.

```text
/opt/remi  (compose project remi-prod, backend/deploy/docker-compose.prod.yml)
  api        ghcr.io/teamstskindia-dev/remi-backend:production   MIGRATE_ON_START, 127.0.0.1:4000 only
  worker     same image                                          queues
  bot        same image                                          Chromium meeting bot
  redis      redis:7-alpine                                      private network only
  watchtower containrrr/watchtower --scope remi --interval 120 --cleanup --rolling-restart
             (DOCKER_API_VERSION=1.44; registry login from /root/.docker/config.json)
```

- The scoped Watchtower only touches containers labelled `com.centurylinklabs.watchtower.scope=remi`. Redis is not
  labelled, so it is never auto-updated.
- **No public address yet.** Ports 80/443 belong to another project's proxy, and Remi does not share it. From your
  machine, reach the API through an SSH tunnel:
  `ssh -N -L 4000:127.0.0.1:4000 root@194.238.16.75`, then use `http://localhost:4000`.
- **Public HTTPS: `https://api.leogix.io`** through Cloudflare. `leogix.io`'s DNS has been on Cloudflare since 2026-11-04.
  - Only `api` is Proxied (🟠). `admin`, `web`, `@` and `www` are DNS only and point to Vercel and the existing site as
    before.
  - Cloudflare terminates TLS on 443 (SSL mode **Full (strict)**, minimum TLS 1.2, Always Use HTTPS). An **Origin Rule**
    (`http.host eq "api.leogix.io"` → port **8444**) forwards to Remi's own `edge` Caddy, because 80/443 on the VPS belong
    to another project.
  - `edge` serves a **Cloudflare Origin CA certificate** (`/opt/remi/edge/certs`, valid until **2041-10-31**; the key was
    generated on the server and never left it). Nothing needs renewing.
  - `edge` accepts connections **only from Cloudflare's IP ranges**, and passes the visitor's IP from `CF-Connecting-IP`
    to the API for rate limits and lockouts. If Cloudflare publishes new ranges (https://www.cloudflare.com/ips), update
    both lists in `backend/deploy/edge/Caddyfile`.
  - `/opt/remi/.env`: `COMPOSE_PROFILES=edge`, `API_DOMAIN=api.leogix.io`. `.env.production`:
    `API_PUBLIC_URL=https://api.leogix.io` and
    `GOOGLE_REDIRECT_URI=https://api.leogix.io/api/v1/auth/google/callback`.
  - Cloudflare's free plan caps request bodies at 100 MB, so recording uploads above that are rejected at the edge.

## 3. Release pipeline (`.github/workflows/ci-cd.yml`)

```text
PR / push ──► changes ──► verify-backend │ verify-web │ verify-admin │ verify-mobile   (only what changed)
                          backend-image-check (PRs: the Docker image builds)

merge to main ─► backend changed ─► backend-image: push remi-backend:<sha> + :production
                                     └► Watchtower (≤ 2 min) pulls :production, restarts api → worker → bot;
                                        the api applies pending Prisma migrations on start
                                     └► deploy-backend: once API_PUBLIC_URL is set, waits until its /api/v1/health
                                        reports version == <sha> (skipped with a warning while the API is private)
               ─► web changed   ─► deploy-web   (Vercel CLI)    ┐ wait for the backend rollout;
               ─► admin changed ─► deploy-admin (Vercel CLI)    ┘ held back if any backend stage failed
```

| Changed folder | Verified on every PR/push | Released on merge to `main` |
|---|---|---|
| `backend/**` | typecheck, lint, unit tests, build, migrations + seed on fresh pgvector, Docker build | VPS via Watchtower |
| `web/**` | typecheck, lint, production build | Vercel (website) |
| `admin/**` | typecheck, lint, production build | Vercel (admin) |
| `mobile/**` | typecheck, lint | never (EAS builds are manual) |
| `.github/workflows/**` | all apps | nothing |

- **Manual release:** Actions → CI/CD → Run workflow on `main` with `deploy` = `all` | `backend` | `web` | `admin`.
- **No server secrets in GitHub:** the backend deploy needs none, because the server pulls the image. The image is
  private: Watchtower uses the server's existing `ghcr.io` login, the same one `leogix-prod` uses. That account needs
  read access to the `remi-backend` package. It has it automatically when it can read the `ai_reminder` repository,
  because CI links the package to the repo through the `org.opencontainers.image.source` label.
- **Rollback:** push or re-run an older commit, or on the server pin a previous build. Each release is also tagged
  `:<sha>`:
  ```bash
  cd /opt/remi && REMI_IMAGE=ghcr.io/teamstskindia-dev/remi-backend:<sha> docker compose up -d api worker bot
  ```
  While pinned, Watchtower follows `:<sha>`. Run `docker compose up -d` without `REMI_IMAGE` to return to `:production`.
- **Schema changes:** migrations are forward-only and Watchtower restarts containers one at a time, so for a few
  seconds old and new code can run together. Keep releases backward compatible (expand → migrate → contract).

## 4. GitHub and Vercel settings

**Repository variable** (Settings → Secrets and variables → Actions → Variables): `API_PUBLIC_URL`, the public API
origin, which the rollout check uses. Leave it unset while the API is private.

**Vercel** (website and admin):

1. Create two projects (e.g. `remi-web`, `remi-admin`) and leave Root Directory empty. CI runs the CLI inside `web/`
   and `admin/`. `vercel.json` in each app turns off Vercel's own Git deployments, so only this pipeline deploys.
2. Production env vars:
   - **Website:** `NEXT_PUBLIC_API_URL`, `API_URL_INTERNAL` (= the API URL), `NEXT_PUBLIC_SITE_URL`, and
     `REVALIDATE_SECRET` set to the same value as `WEB_REVALIDATE_SECRET` in `.env.production`.
   - **Admin (same-origin mode, required on `*.vercel.app`):** `NEXT_PUBLIC_API_PROXY=true`,
     `API_PROXY_TARGET=https://api.leogix.io` and `NEXT_PUBLIC_WEB_URL`. The admin then calls `/api/v1` on its own domain
     and Vercel forwards it to the API, so the login cookies belong to the admin's domain. Redeploy after changing
     these: `NEXT_PUBLIC_*` values are baked in at build time.
3. Secrets: `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID_WEB`, `VERCEL_PROJECT_ID_ADMIN`.
4. Variables: `WEB_DEPLOY_ENABLED=true`, `ADMIN_DEPLOY_ENABLED=true`.
5. Domains: put the website on `<domain>`, the admin on `admin.<domain>` and the API on `api.<domain>` (all under one
   parent), and set `COOKIE_DOMAIN=.<domain>` in `.env.production`. Browser sign-in needs the shared parent domain:
   `*.vercel.app` + `*.hstgr.cloud` cannot share cookies.

## 5. Operations (on the VPS)

```bash
cd /opt/remi
docker compose ps                                  # remi-prod containers + health
docker compose logs -f --tail 100 api worker bot   # structured JSON logs (secrets redacted)
docker compose logs --tail 50 watchtower           # update checks / pulls
curl -s http://127.0.0.1:4000/api/v1/health        # {"status":"ok","uptime":…,"version":"<sha>","checks":{…}}
```

- **Add or change an app variable:** a deploy ships code only. CI never sees the app secrets, so a variable you add to
  `backend/.env.production` on your machine does **not** reach production by itself. Push it:
  ```bash
  cd backend
  npm run env:push -- --dry-run   # which variables differ from the server (names only, never values)
  npm run env:push                # asks, uploads (keeps .env.production.bak-<time>), recreates api/worker/bot,
                                  # waits until healthy, restores the backup if they are not
  ```
  (`backend/deploy/push-env.sh`; it only touches `/opt/remi/.env.production` and Remi's containers.) Push new
  variables **before** merging code that needs them.
- **Hostinger's Docker Manager → Environment box** shows `/opt/remi/.env`, which holds only compose settings
  (`COMPOSE_PROFILES=edge`, `API_DOMAIN`). That is expected. App variables live in `/opt/remi/.env.production`, which
  that screen does not show. Do not paste secrets into the Environment box, because the containers don't read it.
- **Change the stack definition:** copy `backend/deploy/docker-compose.prod.yml` to `/opt/remi/docker-compose.yml`, then
  run `docker compose up -d`. Watchtower updates images, not the compose file.
- **Recall.ai meeting bots (recommended).** Google Meet refuses many self-hosted bots, so production can hand
  joins to Recall.ai instead:
  1. Create a Recall.ai workspace (pick the region once: `us-east-1`, `us-west-2`, `eu-central-1` or `ap-northeast-1`)
     and an API key under **Developers → API Keys**.
  2. In **Webhooks**, add the endpoint `https://api.leogix.io/api/v1/webhooks/recall` and subscribe it to every
     `bot.*` event. Under **Developers → API Keys & Secrets**, create a workspace verification secret (`whsec_…`).
  3. Add to the git-ignored `backend/.env.production`:
     ```sh
     RECALL_API_KEY=<key>
     RECALL_REGION=us-east-1
     RECALL_WEBHOOK_SECRET=whsec_<secret>
     ```
     then `cd backend && npm run env:push`. This copies the file to `/opt/remi/.env.production` and restarts
     api/worker/bot.
  4. Admin → **Meeting bot → Provider**: choose **Recall.ai**, press **Test connection**, save. The next bot that
     joins uses it; switch back to Self-hosted Chromium the same way.

  Webhooks without a valid signature (or older than 5 minutes) get `401` and are logged as `recall webhook refused`.
  Event processing shows up on **Admin → System → Queues → Bot events**.
- **Meeting bot sign-in (self-hosted provider, one time).** Google Meet refuses signed-out automated guests ("You can't join this video
  call"), so the bot joins signed in to its **own** Google account, for example `remi.notetaker@gmail.com`. Name the
  account "Remi Notetaker"; meeting hosts see that name and admit it. The session lives in the `bot-profile` volume,
  which only `bot` and `bot-login` mount.
  ```bash
  # on the VPS
  cd /opt/remi && docker compose stop bot
  BOT_LOGIN_VNC_PASSWORD='<temporary password>' docker compose run --rm --service-ports bot-login
  # on your Mac, in another terminal: SSH tunnel to the VNC port (published on the server's loopback only)
  ssh -N -L 5900:127.0.0.1:5900 root@194.238.16.75
  # open vnc://localhost:5900 (Finder → Go → Connect to Server), enter the temporary password,
  # sign in to the bot account in the Chromium window, then press Ctrl+C on the VPS
  docker compose start bot
  ```
  Repeat if Google signs the bot out (failure reason: "…not signed in to a Google account").
- **First-time bootstrap** (already done on 194.238.16.75). Build or pull the image, then:
  ```bash
  install -d -m 0700 /opt/remi
  # copy backend/deploy/docker-compose.prod.yml → /opt/remi/docker-compose.yml
  # copy backend/.env.production → /opt/remi/.env.production, then chmod 600
  cd /opt/remi && docker compose up -d   # the api migrates Supabase and seeds an empty database on first start
  ```
