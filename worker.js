#!/usr/bin/env node
'use strict';
/**
 * Baccarat history API - worker ban Node.js (thay cho baccarat_api.py)
 *
 * - Lay lich su full ban tu Sexy Casino (fly88b.vip) bang Chromium (playwright)
 * - Luu lich su vao KV (file JSON tung ban) KHONG GIOI HAN, khong ton quota
 * - Chay HTTP server + tuy chon mo tunnel trycloudflare (cloudflared)
 *
 * Chay:
 *   node worker.js                  # in ket qua 1 lan
 *   node worker.js --json           # in JSON
 *   node worker.js --serve 8000     # HTTP API
 *   node worker.js --serve 8000 --tunnel   # HTTP + trycloudflare URL
 *
 * Endpoints:
 *   GET /api/baccarat               -> JSON full ban (lich_su da gop KV)
 *   GET /api/baccarat?format=text   -> text
 *   GET /api/baccarat/lich_su       -> text dung format
 *   GET /api/baccarat/history       -> lich su tich luy tu KV (khong can scrape)
 *   GET /health
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// ---------------------------------------------------------------- config
const CFG = {
  USERNAME: process.env.BACC_USER || 'pzsb8252',
  PASSWORD: process.env.BACC_PASS || 'Huykhang@123',
  SITE: process.env.BACC_SITE || 'https://fly88b.vip',
  SUB_URL: (process.env.BACC_SITE || 'https://fly88b.vip') + '/home/subgame?gameCategoryId=4&platformId=1012',
  UA: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
};
const DIR = __dirname;
const STATE_FILE = process.env.STATE_FILE || path.join(DIR, 'state_m.json');
const KV_DIR = process.env.KV_DIR || path.join(DIR, 'kv');
const CHROME = process.env.CHROME_PATH || (fs.existsSync('/usr/local/bin/chromium') ? '/usr/local/bin/chromium' : undefined);

const ROAD_MAP = {
  0: 'B', 1: 'P', 2: 'T',
  3: 'B', 4: 'B', 5: 'B',
  6: 'P', 7: 'P', 8: 'P',
  9: 'T', 10: 'T', 11: 'T',
};

function log(...a) { console.error('[baccarat]', ...a); }

// ---------------------------------------------------------------- playwright
function loadPlaywright() {
  try { return require('playwright'); } catch (e) {}
  try {
    const root = require('child_process').execSync('npm root -g').toString().trim();
    return require(path.join(root, 'playwright'));
  } catch (e) {
    throw new Error('khong tim thay playwright (npm i -g playwright)');
  }
}

const REMOVE_OVERLAY_JS = `() => {
  document.querySelectorAll('div').forEach(d => {
    const s = getComputedStyle(d);
    if ((s.position === 'fixed' || s.position === 'absolute') && d.offsetWidth > 200
        && d.offsetHeight > 200
        && /popup|modal|mask|dialog|guide|overlay|alert/i.test(d.className)) d.remove();
  });
}`;

function toFn(src) {
  return new Function('return (' + src + ')')();
}

function findCardJS(re) {
  return toFn(`() => {
    const rx = new RegExp(${JSON.stringify('')} + "${re}", 'i');
    const els = [...document.querySelectorAll('*')].filter(e => {
      if (e.children.length) return false;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(e.tagName)) return false;
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && rx.test((e.innerText || '').trim());
    });
    const el = els.find(e => /baccarat c0?6/i.test((e.innerText || '').trim())) || els[0];
    if (!el) return null;
    let c = el;
    while (c.parentElement && c.getBoundingClientRect().height < 400) c = c.parentElement;
    c.scrollIntoView({block:'center', inline:'center'});
    const r = c.getBoundingClientRect();
    return {x: r.x + r.width/2, y: r.y + r.height/2};
  }`);
}

async function openGame(page) {
  await page.goto(CFG.SUB_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  await page.evaluate(toFn(REMOVE_OVERLAY_JS));
  let box = null;
  for (const re of ['baccarat c0?6', 'baccarat c', 'baccarat']) {
    box = await page.evaluate(findCardJS(re));
    if (box) break;
  }
  if (!box) return null;
  await page.waitForTimeout(400);
  await page.mouse.click(box.x, box.y);
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(1000);
    const f = page.frames().find(f => f.url().includes('wlyss.net'));
    if (f) {
      await page.waitForTimeout(1500);
      return f;
    }
  }
  return null;
}

async function doLogin(page) {
  await page.goto(CFG.SITE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(7000);
  await page.evaluate(() => {
    const els = [...document.querySelectorAll('*')].filter(e => e.children.length === 0 && (e.innerText || '').trim() === 'ÄÄng Nháº­p');
    if (els[0]) els[0].click();
  });
  await page.waitForTimeout(2500);
  const ins = page.locator('input.ui-input__input:not([type=checkbox])');
  if (await ins.count() >= 2) {
    await ins.nth(0).click(); await ins.nth(0).fill(CFG.USERNAME);
    await ins.nth(1).click(); await ins.nth(1).fill(CFG.PASSWORD);
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      for (const e of document.querySelectorAll('button')) {
        const r = e.getBoundingClientRect();
        if ((e.innerText || '').trim() === 'ÄÄng Nháº­p' && r.width > 0 && r.y >= 0
            && r.x < window.innerWidth && r.y < window.innerHeight) { e.click(); break; }
      }
    });
    await page.waitForTimeout(9000);
  }
}

// ---------------------------------------------------------------- KV (file, khong gioi han)
function kvPath(tid) { return path.join(KV_DIR, String(tid) + '.json'); }

function kvGet(tid) {
  try { return JSON.parse(fs.readFileSync(kvPath(tid), 'utf8')); } catch (e) { return null; }
}

function kvPut(tid, obj) {
  fs.mkdirSync(KV_DIR, { recursive: true });
  const p = kvPath(tid);
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, p);
}

function kvAll() {
  let files = [];
  try { files = fs.readdirSync(KV_DIR).filter(f => f.endsWith('.json')); } catch (e) { return []; }
  const out = [];
  for (const f of files) {
    try { out.push(JSON.parse(fs.readFileSync(path.join(KV_DIR, f), 'utf8'))); } catch (e) {}
  }
  return out.sort((a, b) => (a.table_id || 0) - (b.table_id || 0));
}

function mergeKv(row) {
  const tid = row.table_id;
  const cur = kvGet(tid) || { table_id: tid, table: row.table, dealer: row.dealer || '', shoes: [] };
  cur.table = row.table || cur.table;
  if (row.dealer) cur.dealer = row.dealer;
  cur.updated = Date.now();

  const shoeKey = row.game_shoe != null ? String(row.game_shoe) : 'na';
  let seg = cur.shoes.find(s => String(s.shoe) === shoeKey);
  if (!seg) {
    seg = { shoe: shoeKey, seq: '', round: 0, first_seen: Date.now() };
    cur.shoes.push(seg);
  }
  if ((row.lich_su || '').length >= (seg.seq || '').length) {
    seg.seq = row.lich_su || '';
    if (row.game_round != null) seg.round = row.game_round;
  }
  seg.last_seen = Date.now();
  kvPut(tid, cur);

  const allSeq = cur.shoes.map(s => s.seq || '').join('');
  const seq = seg.seq || '';
  return Object.assign({}, row, countOf(seq), {
    table: cur.table || row.table,
    dealer: row.dealer || cur.dealer || '',
    game_shoe: row.game_shoe != null ? row.game_shoe : shoeKey,
    lich_su: seq,
    so_shoe_da_luu: cur.shoes.length,
    lich_su_tat_ca: allSeq,
    so_van_tat_ca: allSeq.length,
  });
}

function countOf(seq) {
  let B = 0, P = 0, T = 0;
  for (const c of seq) { if (c === 'B') B++; else if (c === 'P') P++; else if (c === 'T') T++; }
  return { so_van: seq.length, B, P, T };
}

// ---------------------------------------------------------------- scrape
let cache = { ts: 0, data: null };
let inflight = null;

async function scrapeAll() {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({
    headless: true,
    executablePath: CHROME,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const kw = {
    viewport: { width: 430, height: 900 },
    hasTouch: true,
    isMobile: true,
    userAgent: CFG.UA,
  };
  if (fs.existsSync(STATE_FILE)) kw.storageState = STATE_FILE;
  const ctx = await browser.newContext(kw);
  const page = await ctx.newPage();
  try {
    let fr = await openGame(page);
    if (!fr) {
      log('state het han, login lai...');
      await doLogin(page);
      try { await ctx.storageState({ path: STATE_FILE }); } catch (e) {}
      fr = await openGame(page);
    }
    if (!fr) throw new Error('khong vao duoc game');
    const mm = /jsessionid=([0-9A-Za-z]+)/.exec(fr.url());
    if (!mm) throw new Error('khong co jsessionid');
    const jsid = mm[1];

    async function post(apiPath, body) {
      const txt = await fr.evaluate(async ([p, b]) => {
        const r = await fetch(p, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
          body: b,
          credentials: 'include',
        });
        return await r.text();
      }, [`${apiPath};jsessionid=${jsid}`, body]);
      const t = txt.replace(/^\uFEFF/, '').trim();
      if (t.startsWith('<')) throw new Error('session expired');
      return JSON.parse(t);
    }

    const hall = await post('/player/query/queryInitGameHall', 'gameGroupId=-1');
    const tables = hall.tableItems || [];
    const tidOf = t => (t.tableInfo && t.tableInfo.tableID) || t.tableID || 0;
    const out = [];
    const sorted = tables.slice().sort((a, b) => tidOf(a) - tidOf(b));
    for (let i = 0; i < sorted.length; i++) {
      const t = sorted[i];
      const tid = tidOf(t);
      let d;
      try {
        d = await post('/player/query/queryInitTableInfo', `tableID=${tid}`);
      } catch (e) {
        log('loi ban', tid, String(e).slice(0, 80));
        continue;
      }
      const ti = ((d.tableItem || {}).tableInfo) || {};
      const ri = ((d.tableItem || {}).roadInfo) || {};
      const roads = (ri.markerRoads || []).slice().sort((a, b) => (a.stampTime || 0) - (b.stampTime || 0));
      const lich_su = roads.map(m => ROAD_MAP[m.road] || '').join('');
      const name = ti.tableName || (t.tableInfo && t.tableInfo.tableName) || '';
      const dealer = ti.dealerName || '';
      const base = {
        stt: i + 1,
        table_id: tid,
        table: name,
        dealer,
        game_shoe: ri.gameShoe != null ? ri.gameShoe : ti.gameShoe,
        game_round: ri.gameRound != null ? ri.gameRound : ti.gameRound,
        lich_su,
        text: '',
      };
      const row = mergeKv(base);
      row.text = `tong_ban ${row.stt} :${row.table} dealer_${row.dealer} lich_su ${row.lich_su}`;
      out.push(row);
    }
    return out;
  } finally {
    await browser.close();
  }
}

async function getHistory(ttl, force) {
  const now = Date.now();
  if (!force && cache.data && now - cache.ts < ttl * 1000) return cache.data;
  if (!inflight) {
    inflight = scrapeAll()
      .then(data => { cache = { ts: Date.now(), data }; return data; })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

function asText(rows) { return rows.map(r => r.text).join('\n'); }

function asJson(rows) {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  const ts = d.toISOString().replace('T', ' ').slice(0, 19);
  return {
    tong_ban: rows.length,
    cap_nhat: ts,
    format_tieu_de: 'tong_ban 1 :C06 dealer_Jisoo lich_su PPBBBBPBBB',
    ban: rows,
  };
}

// ---------------------------------------------------------------- HTTP server
function send(res, code, body, ctype) {
  const raw = Buffer.from(String(body), 'utf8');
  res.writeHead(code, {
    'Content-Type': ctype || 'application/json; charset=utf-8',
    'Content-Length': raw.length,
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(raw);
}

function makeServer(ttl) {
  return http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const p = u.pathname.replace(/\/+$/, '') || '/';
    const fmt = u.searchParams.get('format') || (p.endsWith('lich_su') ? 'text' : 'json');
    const force = u.searchParams.get('force') === '1';
    try {
      if (p === '/' || p === '/api') {
        return send(res, 200, JSON.stringify({
          ok: true,
          endpoints: ['/api/baccarat', '/api/baccarat/lich_su', '/api/baccarat/history', '/health'],
        }));
      }
      if (p === '/health') return send(res, 200, JSON.stringify({ ok: true }));
      if (p === '/api/baccarat/history') {
        const all = kvAll().map(t => {
          const cur = (t.shoes && t.shoes.length) ? t.shoes[t.shoes.length - 1] : { seq: '' };
          const allSeq = (t.shoes || []).map(s => s.seq || '').join('');
          return {
            table_id: t.table_id,
            table: t.table,
            dealer: t.dealer || '',
            updated: t.updated,
            so_shoe_da_luu: (t.shoes || []).length,
            lich_su: cur.seq || '',
            lich_su_tat_ca: allSeq,
            so_van_tat_ca: allSeq.length,
            shoes: t.shoes || [],
          };
        });
        return send(res, 200, JSON.stringify({ tong_ban: all.length, ban: all }, null, 2));
      }
      if (p === '/api/baccarat' || p === '/api/baccarat/lich_su') {
        const rows = await getHistory(ttl, force);
        if (p === '/api/baccarat/lich_su' || fmt === 'text') return send(res, 200, asText(rows), 'text/plain; charset=utf-8');
        return send(res, 200, JSON.stringify(asJson(rows), null, 2));
      }
      return send(res, 404, JSON.stringify({ error: 'not found' }));
    } catch (e) {
      log('handler err', String(e).slice(0, 200));
      return send(res, 502, JSON.stringify({ error: String(e).slice(0, 300) }));
    }
  });
}

function startTunnel(port) {
  const localBin = path.join(DIR, 'cloudflared');
  const bin = fs.existsSync(localBin) ? localBin : 'cloudflared';
  const protocol = process.env.TUNNEL_PROTOCOL || 'http2';
  const edgeIp = process.env.TUNNEL_EDGE_IP || '';
  const args = ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate', '--protocol', protocol];
  if (edgeIp) args.push('--edge-ip-version', '4');

  let child;
  let retries = 0;
  let stopped = false;

  const spawnOnce = () => {
    if (stopped) return;
    child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let printed = false;
    let bufTail = '';

    const onData = (buf) => {
      const s = buf.toString();
      bufTail = (bufTail + s).slice(-4096);
      const m = /(https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com)/i.exec(bufTail);
      if (m && !printed) {
        printed = true;
        retries = 0;
        console.log('TUNNEL_URL=' + m[1]);
        console.log(`API: ${m[1]}/api/baccarat`);
        console.log(`TEXT: ${m[1]}/api/baccarat/lich_su`);
      }
    };

    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) => log('cloudflared spawn err', err.message));
    child.on('exit', (c) => {
      if (stopped) return;
      retries += 1;
      const delay = Math.min(30000, 1500 * Math.pow(2, Math.min(retries, 4)));
      log(`cloudflared thoat (${c}), thu lai sau ${delay}ms`);
      setTimeout(spawnOnce, delay);
    });
  };

  spawnOnce();

  const cleanup = () => {
    stopped = true;
    try { if (child && !child.killed) child.kill('SIGTERM'); } catch (e) {}
  };
  process.on('SIGINT', () => { cleanup(); process.exit(0); });
  process.on('SIGTERM', () => { cleanup(); process.exit(0); });
  return { kill: cleanup };
}

function arg(name, def) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return def;
}
function flag(name) { return process.argv.includes(name); }

async function main() {
  const serveArg = process.argv.indexOf('--serve');
  const hasServe = serveArg >= 0;
  const port = parseInt(arg('--serve', arg('--port', '8000')), 10) || 8000;
  const ttl = parseInt(arg('--ttl', '15'), 10) || 15;

  if (hasServe) {
    const srv = makeServer(ttl);
    srv.listen(port, '0.0.0.0', () => {
      log(`HTTP API chay tai http://0.0.0.0:${port}/api/baccarat (ttl=${ttl}s)`);
    });
    if (flag('--tunnel')) startTunnel(port);
    // warm cache
    getHistory(0, true).catch(e => log('warm err', String(e).slice(0, 120)));
    // tu dong lam moi lich su (khong de request nao phai cho scrape)
    const refresh = parseInt(arg('--refresh', '60'), 10);
    if (refresh > 0) {
      setInterval(() => {
        getHistory(0, true).catch(e => log('refresh err', String(e).slice(0, 120)));
      }, refresh * 1000);
    }
    return;
  }

  const rows = await getHistory(0, true);
  if (flag('--json')) console.log(JSON.stringify(asJson(rows), null, 2));
  else console.log(asText(rows));
}

main().catch(e => { console.error('ERR', e && e.message ? e.message : e); process.exit(1); });
