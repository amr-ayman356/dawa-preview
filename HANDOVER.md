# HANDOVER — دليل الدوا (preview work)

Written at the end of the task that built this. Everything here is true as of the last commit on `main`.
No secrets are in this file or in `ops/`.

## What is live today

Repo: `amr-ayman356/dawa-preview` (GitHub Pages, branch `main`, folder `/`, `noindex,nofollow` + `robots.txt` disallow).

- `https://amr-ayman356.github.io/dawa-preview/` — deeper v1 of the «الرف» design
- `.../dawa-preview/a/` — quiet / refined variant
- `.../dawa-preview/b/` — layered variant, **the active one**, all features below are here

The repo holds the app already built: `b/index.html`, `b/assets/app.js`, `b/assets/app.css`, `b/data/drugs.json`, `b/sw.js`, `b/manifest.webmanifest`. There is no build step — edit those files directly.

Untouched live apps (do not publish to them without Amr's word):
Egypt `amr-ayman356/dawa` @ `30c6620`, Saudi `amr-ayman356/dawa-sa` @ `83d9e34`.

## What is built in /b/ (all checked at 390 px on the deployed site)

- Shelf design: warm paper, Almarai 400/700/800 self-hosted, tabular numerals, no gradients, no glow, no emoji.
- Drug page: one line with molecule · strength · pack, «آخر تحديث للسعر في البيانات» line, actions (حفظ / مشاركة / قارن).
- Savings in EGP (not percentages) inside a group that matches form **and** strength exactly; the current drug's own row has no delta. Unknown strength or form = reference only: heading says «مرجعي — مش مقارنة سعر», no badge, no savings, name order.
- The therapeutic-family list at the bottom of a drug page is reference only: alphabetical, no badge, no savings.
- Compare two drugs (`#/cmp/<a>/<b>`): a price comparison only. Same form + strength says so; different says «مقارنة سعر بس» and that they are not interchangeable.
- Tolerant search: Arabic/English, hamza and alef variants, taa marbuta, Arabic-Indic digits, typos (bigram similarity), wildcards. Empty state offers near-brand suggestions and real categories.
- Categories merged from the real classification field when two spellings differ only by plural, spacing, hyphens or case: 2,192 raw → 1,964 categories, 160 merged groups, real counts. Arabic labels over the verbatim keys.
- Share via Web Share API, `wa.me` fallback. Favourites + recent search on the device. Price-change block for saved drugs («تغيّر سعرها», shows once). Course reminder for antibiotics: length picked by the user, plain reminder, on the device.
- One old-data warning, on the home screen only, next to the snapshot date (the data has a single `asOf` of 2026-06 for all 25,070 rows — there is no per-drug date).
- Counters are wired but **inert**: they only run when `API_BASE` is set in `b/assets/app.js` (search `var API_BASE`). They collect event names only and send one batched request per visit.

## Blocked: the Cloudflare D1 approval

`ops/worker/` holds the worker (`POST /report`, `POST /count`, `GET /stats?key=…`) and `ops/worker/schema.sql` its D1 tables. `ops/deploy-worker.sh` deploys it.

It is not deployed because no available token can create a D1 database:

- Vault item **"Cloudflare API token for ChannelX deploy"**: authenticates, can list Workers scripts and KV namespaces, but every D1 call returns `{"code":10000,"message":"Authentication error"}` (list and create both). Workers + KV only.
- Vault item **"Cloudflare dashboard hosting (agent)"**: refused for sandbox use until Amr approves it (main has the approval link).

Until it lands, the «السعر غلط؟» control is hidden (`API_BASE` empty ⇒ no button, no panel, nothing is sent anywhere) and the counters send nothing.

What the deployment unblocks: price reports with a manual review queue (never automatic price changes), and the anonymous counters (sessions, searches, result/alternative clicks, shares, favourites, reports).

## Deploy once a D1-capable token exists

```bash
# 1. materialise the token into a file (never print it)
tools vault write-file --name "<vault item name>" --key password --return-channel whatsapp --json
#    -> {"path":"/home/sandbox/.vault/<slug>/password"}

# 2. deploy: creates dawa-db (reused if it exists), applies the tables,
#    uploads dawa-api with the D1 binding + two generated secrets
bash ops/deploy-worker.sh /home/sandbox/.vault/<slug>/password
#    prints WORKER_URL=https://dawa-api.<subdomain>.workers.dev and STATS_KEY=<random>
#    store STATS_KEY in the vault; it must never be committed

# 3. point the app at it
#    b/assets/app.js : var API_BASE = 'https://dawa-api.<subdomain>.workers.dev';
#    b/sw.js         : bump var CACHE (e.g. dawa-b11) or returning visitors keep old files

# 4. push (token deleted after), then test for real
curl -s -X POST "$WORKER_URL/report" -H 'Content-Type: application/json' \
     -d '{"drug":16764,"shown":46,"price":0}'          # expect 400 {"error":"bad_price"} — 0 is refused
curl -s -X POST "$WORKER_URL/report" -H 'Content-Type: application/json' \
     -d '{"drug":16764,"shown":46,"price":9999,"pharmacy":"test"}'   # expect {"ok":true}
curl -s -X POST "$WORKER_URL/count" -H 'Content-Type: text/plain' \
     -d '{"counts":{"session":1,"search":1}}'          # expect {"ok":true,"stored":2}
curl -s "$WORKER_URL/stats?key=$STATS_KEY"             # the test report shows up here
# then mark the test row rejected:
#   wrangler d1 execute dawa --remote --command "UPDATE price_reports SET status='rejected' WHERE id=<id>"
```

Free plan only. Workers Free 100k requests/day is shared across every worker on the account (ChannelX, pixfind, elbasha-bot, this one), resetting 00:00 UTC; D1 has its own allowance. The app is built for one counter request per visit, so the cost is near zero. If any step asks for a card, stop and report.

Do not touch the ChannelX workers, their D1 databases or their secrets. This is `dawa-api` and `dawa-db`, separate names, nothing shared.

## Waiting on Amr

1. Which of the three variants he wants: root (deeper v1), `/a/`, or `/b/`. The others get deleted.
2. Publish approval to port the chosen variant to the live Egypt app (and Saudi), including the form+strength rule for savings and the cheapest badge.
3. Approval of the Cloudflare vault item above, if the worker is to go live.

## Rules a successor must keep

- Preview only. Nothing goes on the Egypt or Saudi app until Amr says publish.
- Same data, nothing invented. Arabic-first, Almarai, no gradients, no glow, no emoji, nothing AI-looking.
- Savings and the «الأرخص» badge only between products that match form **and** strength exactly. Unknown form or strength is reference only.
- The compare view is a price comparison, never a claim of equivalence.
- One old-data warning, on the home screen only.
- Counters: event names only, one batched request per visit, no drug names, no search terms, no history. Reports: drug id, price shown, reported price, optional pharmacy — nothing else.
- Course reminder: user-picked length only, plain reminder, no dosing advice.
- Push recipe: materialise the vault item "GitHub token for channelsbase repo", push with
  `git -c http.extraHeader="Authorization: Basic $(printf 'x-access-token:%s' "$T" | base64 -w0)" push <url> main`,
  delete the token file immediately after. Commit as `Amr Ayman <amr-ayman356@users.noreply.github.com>`.
- Bump `var CACHE` in `b/sw.js` on every asset change.
- Verify visually: headless Chrome at 390 CSS px against the deployed URL, then read the PNG.
