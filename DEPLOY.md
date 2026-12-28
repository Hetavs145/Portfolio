# Deploy guide

Two places need configuration, and it matters which key goes where — putting the RapidAPI
key in Vercel does nothing, because the LinkedIn scrape runs in GitHub Actions, not in the
chat API.

| Where | What runs there | Keys it needs |
| --- | --- | --- |
| **Vercel** | the React site **and** the chat API (`api/*.js` serverless functions) | `NVIDIA_API_KEY` (and/or `OPENROUTER_API_KEY`), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `GITHUB_ISSUES_TOKEN`, optional `ALLOWED_ORIGINS` |
| **GitHub Actions** | daily knowledge-base refresh and the eval on PRs | `NVIDIA_API_KEY` (or `OPENROUTER_API_KEY`), `RAPIDAPI_KEY` |

Both the site and the API deploy from the same push to `main`, so there is no separate
backend to host, keep awake or redeploy. (Production ran the API on Render's free plan until
December 2026; serverless functions don't sleep, so no keep-alive is needed.)

---

## 1. Vercel — site and chat API

Vercel → the project → **Settings → Environment Variables** (Production, and Preview if you
want the chat to work on preview deployments):

```
NVIDIA_API_KEY        = nvapi-...           chat (primary provider)
OPENROUTER_API_KEY    = sk-or-v1-...        fallback provider (optional but recommended)
TELEGRAM_BOT_TOKEN    = ...                 leads + unanswered-question alerts
TELEGRAM_CHAT_ID      = ...
GITHUB_ISSUES_TOKEN   = github_pat_...      opens kb-miss issues (Issues: read/write on this repo)
ALLOWED_ORIGINS       = https://portfolio.vaquah.in   (optional, see below)
```

**Do not set `VITE_AGENT_API_URL`.** Empty means the site calls its own `/api/chat`, which is
what you want. Set it only to point the site at an API hosted somewhere else.

`ALLOWED_ORIGINS`: requests from the site's own origin (production or a preview URL) are
always allowed. Leave it unset and other websites can call the API too, spending your keys;
set it to your domain to refuse them. Localhost is added automatically for development.

`vercel.json` gives the functions 60 seconds (a streamed reply takes about 5–30s) and bundles
`server/data/**`, the committed index and parsed resumes the agent reads at runtime.

### Verify

```bash
curl https://portfolio.vaquah.in/api/health
```

```json
{ "status": "ok", "provider": "nvidia-nim", "retrieval": "vector", "chunks": 166, "indexBuiltAt": "..." }
```

`"retrieval": "vector"` is the thing to check. If it says `lexical (no index)`, the index
wasn't bundled — check `functions` in `vercel.json` and that `server/data/index.json` is
committed. `"provider": null` means the API keys aren't set for this environment.

```bash
curl -X POST https://portfolio.vaquah.in/api/chat \
  -H 'Content-Type: application/json' \
  -d '{"messages":[{"role":"user","content":"What is Kontexo?"}]}'
```

A correct answer mentions the MCP gateway, 19 tools and the 10-node LangGraph state machine.

**Rate limits** are per visitor IP (10 chat messages a minute, more per day; fewer for
recruiter mode). On serverless each running instance counts separately, so they're a speed
bump against scripts rather than a hard wall; the model providers' quotas are the backstop.

---

## 2. GitHub Actions — the daily refresh

Repo → **Settings → Secrets and variables → Actions**.

Secrets:

```
NVIDIA_API_KEY or OPENROUTER_API_KEY (chat only)
OPENROUTER_API_KEY      (fallback, and the eval's backup chat provider)
RAPIDAPI_KEY            (LinkedIn; omit and LinkedIn is skipped cleanly)
RAPIDAPI_KEY_FALLBACK   (optional second bucket)
```

Variables (not secrets):

```
LINKEDIN_PROFILE_URL = https://www.linkedin.com/in/hetav-shah-26601722b/
LINKEDIN_SOURCE      = rapidapi
```

Then **Actions → Refresh knowledge base → Run workflow** to test it once by hand.

The workflow scrapes posts daily and the full profile on Mondays, which keeps monthly
RapidAPI spend near 35 of the free 50 credits. It commits only when content actually
changed, and Vercel deploys that push — the chat API included.

### LinkedIn needs one manual step

The API this was built against relocated. Subscribe (free tier) to the new listing:

<https://rapidapi.com/pnd-team-pnd-team/api/professional-network-data>

Until you do, `refresh-linkedin.js` reports *"Not subscribed"*, keeps the last good snapshot,
and every other source keeps working.

If the provider moves again, set the `RAPIDAPI_HOST` repo variable to the new host instead of
changing code.

---

## Local development

```bash
npm run server   # Express on :3001, same handlers as the Vercel functions (server/lib/handlers.js)
npm run dev      # the site; set VITE_AGENT_API_URL=http://localhost:3001 in .env to use it
```

`server/index.js` and `api/*.js` are both thin wrappers over `server/lib/handlers.js`, so local
and production can't drift apart. The Express server also runs on any long-running Node host
if you ever want one.

## Updating the knowledge base by hand

```bash
npm run parse:resumes      # after editing either resume
npm run refresh:linkedin   # pull latest posts/certs
npm run build:index        # re-embed
npm run check:links        # confirm no project links 404
git add server/data && git commit -m "chore: refresh knowledge base" && git push
```

The push is what deploys it.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| `"retrieval": "lexical (no index)"` | index not bundled or not committed (see Verify) |
| `"lexical (index model mismatch)"` | index built with a different embedding model; re-run `build:index` |
| `"provider": null` / `API_KEY not configured` | keys missing in Vercel for this environment (Production vs Preview) |
| 403 from `/api/chat` | a cross-site caller not in `ALLOWED_ORIGINS` (your own site is always allowed) |
| 429 | per-IP rate limit; wait a minute |
| 503 "model pools are all busy" | every model was rate-limited at once; transient, retry shortly |
| Answers are stale | the daily workflow hasn't run or is failing — check the Actions tab |

### Local embeddings

The quantized Apache-2.0 MiniLM model is pinned and its assets verified at build time. Run `node server/scripts/prepare-embedder.js` after installing dependencies before rebuilding or testing retrieval. Vercel bundles the assets and uses CPU inference, not external embedding APIs. Both CI and runtime share one immutable model identity; changing the model requires a full rebuild and retrieval evaluation.
