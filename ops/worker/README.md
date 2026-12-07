# دليل الدوا — worker

Two jobs, one Worker, one D1 database:

- `POST /report` — price reports. Writes one row to `price_reports` with status `new`.
  Nothing is applied automatically; you review rows and set status to `confirmed` or `rejected`.
- `POST /count` — anonymous counters, one row per (day, event) in `counters`. No ids, no cookies.
- `GET /stats?key=STATS_KEY` — JSON of the last 200 counter rows and the 100 newest unreviewed reports.

## Deploy

    wrangler d1 create dawa
    # put the returned database_id in wrangler.toml as [[d1_databases]] binding = "DB"
    wrangler d1 execute dawa --file=schema.sql --remote
    wrangler secret put STATS_KEY     # any long random string you keep
    wrangler secret put IP_SALT      # any random string; used only to hash IPs for rate limits
    wrangler deploy

## Review queue

    # newest 20 reports
    wrangler d1 execute dawa --remote --command \
      "SELECT created_at, drug, name, shown, price, pharmacy FROM price_reports WHERE status='new' ORDER BY created_at DESC LIMIT 20"

    # mark one reviewed
    wrangler d1 execute dawa --remote --command \
      "UPDATE price_reports SET status='confirmed' WHERE id=12"

`CORS` in index.js allows only `https://amr-ayman356.github.io`; change it if the site moves.

Free plan: D1 free tier is 5 GB storage, 5M rows read and 100k rows written per day; a Workers
free plan allows 100k requests per day. For this app the counters and reports sit far below that,
so the running cost is zero.
