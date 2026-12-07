/* دليل الدوا — Cloudflare Worker: price reports + anonymous counters.
   Deploy: wrangler deploy ; D1: wrangler d1 create dawa ; then bind as DB. */

const CORS = {
  'Access-Control-Allow-Origin': 'https://amr-ayman356.github.io',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400'
};
const EVENTS = new Set(['session', 'search', 'result_click', 'alt_click', 'share', 'fav', 'report']);

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS)
  });
}

async function ipHash(request, salt) {
  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (!ip) return '';
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip + '|' + salt));
  return [...new Uint8Array(buf)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}

function today() { return new Date().toISOString().slice(0, 10); }

async function bump(env, event) {
  await env.DB.prepare(
    'INSERT INTO counters (day, event, n) VALUES (?, ?, 1) ' +
    'ON CONFLICT(day, event) DO UPDATE SET n = n + 1'
  ).bind(today(), event).run();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    /* ---- POST /report ---- */
    if (url.pathname === '/report' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch (e) { return json({ ok: false, error: 'bad_json' }, 400); }
      const drug = Number(body.drug);
      const price = Number(body.price);
      if (!Number.isInteger(drug) || drug < 0) return json({ ok: false, error: 'bad_drug' }, 400);
      if (!Number.isFinite(price) || price <= 0 || price > 100000) return json({ ok: false, error: 'bad_price' }, 400);
      const clip = (v, n) => String(v == null ? '' : v).slice(0, n);
      const h = await ipHash(request, env.IP_SALT || 'dawa');
      /* abuse guard: 10 reports per hashed IP per day */
      const seen = await env.DB.prepare(
        "SELECT COUNT(*) AS c FROM price_reports WHERE ip_hash = ? AND created_at >= date('now')"
      ).bind(h).first();
      if (seen && seen.c >= 10) return json({ ok: false, error: 'rate_limited' }, 429);
      /* الحد الأدنى: رقم الدواء، السعر المعروض، السعر المبلَّغ، صيدلية اختيارية، ووقت. */
      await env.DB.prepare(
        'INSERT INTO price_reports (drug, shown, price, pharmacy, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(drug, Number(body.shown) || 0, price, clip(body.pharmacy, 120), h, new Date().toISOString()).run();
      await bump(env, 'report');
      return json({ ok: true });
    }

    /* ---- POST /count  {counts:{search:2,share:1}}  (one request per visit) ---- */
    if (url.pathname === '/count' && request.method === 'POST') {
      let body;
      try { body = JSON.parse(await request.text()); } catch (e) { return json({ ok: false, error: 'bad_json' }, 400); }
      const counts = body && typeof body.counts === 'object' && body.counts ? body.counts : null;
      if (!counts) return json({ ok: false, error: 'bad_payload' }, 400);
      const rows = [];
      for (const [k, v] of Object.entries(counts)) {
        if (!EVENTS.has(k)) continue;
        const n = Math.max(0, Math.min(500, Math.floor(Number(v) || 0)));
        if (n > 0) rows.push([today(), k, n]);
      }
      if (!rows.length) return json({ ok: true, stored: 0 });
      const stmt = env.DB.prepare(
        'INSERT INTO counters (day, event, n) VALUES (?, ?, ?) ' +
        'ON CONFLICT(day, event) DO UPDATE SET n = n + excluded.n'
      );
      await env.DB.batch(rows.map(r => stmt.bind(r[0], r[1], r[2])));
      return json({ ok: true, stored: rows.length });
    }

    /* ---- GET /stats?key=...  (same summary a human reads) ---- */
    if (url.pathname === '/stats' && request.method === 'GET') {
      if (!env.STATS_KEY || url.searchParams.get('key') !== env.STATS_KEY) return json({ ok: false }, 403);
      const last = await env.DB.prepare('SELECT day, event, n FROM counters ORDER BY day DESC, event LIMIT 200').all();
      const reports = await env.DB.prepare(
        "SELECT id, drug, shown, price, pharmacy, created_at FROM price_reports " +
        "WHERE status = 'new' ORDER BY created_at DESC LIMIT 100"
      ).all();
      return json({ ok: true, counters: last.results || [], reports: reports.results || [] });
    }

    return json({ ok: false, error: 'not_found' }, 404);
  }
};
