// Alertas de Preço — servidor (Node 20+, sem dependências externas)
import http from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fetchPrice, SymbolError } from './providers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const POLL_MS = Math.max(2, Number(process.env.POLL_SECONDS || 30)) * 1000;
const NTFY_SERVER = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/+$/, '');
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const MAX_ALERTS = 200;
const STALE_MS = Math.max(5 * 60_000, POLL_MS * 4); // preços mais antigos que isto não disparam alertas
const SYMBOL_RE = /^[A-Z0-9:._\-=^!]{1,40}$/;

const rand = (n) => crypto.randomBytes(n).toString('base64url');
const fmt = (n) =>
  new Intl.NumberFormat('pt-PT', { maximumFractionDigits: n >= 100 ? 2 : n >= 1 ? 4 : 8 }).format(n);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- armazenamento
await mkdir(DATA_DIR, { recursive: true });
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e; // ficheiro corrompido: falha em vez de apagar os dados
  }
}
async function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await rename(tmp, file);
}

const stored = await readJson(CONFIG_FILE, {});
const created = !stored.token;
const config = {
  token: stored.token || rand(18),
  ntfyTopic: stored.ntfyTopic || `alertas-${rand(12)}`,
  webhookSecret: stored.webhookSecret || rand(18),
};
if (created) await writeJson(CONFIG_FILE, config);
if (process.env.APP_TOKEN) config.token = process.env.APP_TOKEN;
if (process.env.NTFY_TOPIC) config.ntfyTopic = process.env.NTFY_TOPIC;
if (process.env.WEBHOOK_SECRET) config.webhookSecret = process.env.WEBHOOK_SECRET;
if (config.token.length < 12) console.warn('Aviso: APP_TOKEN curto. Usa pelo menos 12 caracteres.');

const state = await readJson(STATE_FILE, { alerts: [], history: [] });
state.alerts ||= [];
state.history ||= [];

let saving = Promise.resolve();
function persist() {
  saving = saving.then(() => writeJson(STATE_FILE, state)).catch((e) => console.error('Erro a guardar estado:', e));
  return saving;
}

function addHistory(type, title, message) {
  state.history.unshift({ at: Date.now(), type, title, message });
  state.history.length = Math.min(state.history.length, 100);
}

// ---------------------------------------------------------------- preços
const prices = new Map(); // símbolo -> { price, currency, name, at, error?, errorAt? }
let lastPoll = null;

async function mapLimit(items, limit, fn) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      while (queue.length) await fn(queue.shift());
    }),
  );
}

async function refreshPrices(symbols) {
  await mapLimit(symbols, 5, async (s) => {
    try {
      prices.set(s, { ...(await fetchPrice(s)), at: Date.now() });
    } catch (e) {
      prices.set(s, { ...(prices.get(s) || {}), error: e.message, errorAt: Date.now() });
    }
  });
}

async function livePrice(symbol, maxAgeMs = 5_000) {
  const c = prices.get(symbol);
  if (c && c.price != null && !c.error && Date.now() - c.at < maxAgeMs) return c;
  const entry = { ...(await fetchPrice(symbol)), at: Date.now() };
  prices.set(symbol, entry);
  return entry;
}

async function priceOrThrow(symbol) {
  try {
    return await livePrice(symbol);
  } catch (e) {
    throw new HttpError(400, e instanceof SymbolError ? e.message : `Não consegui obter o preço de ${symbol}: ${e.message}`);
  }
}

// ---------------------------------------------------------------- notificações (ntfy)
async function notify({ title, message, priority = 4, tags = [] }) {
  const body = { topic: config.ntfyTopic, title, message, priority, tags };
  if (PUBLIC_URL) body.click = PUBLIC_URL;
  const res = await fetch(NTFY_SERVER, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`O ntfy respondeu HTTP ${res.status}`);
}

// ---------------------------------------------------------------- lógica dos alertas
const isHit = (a, price) => (a.condition === 'above' ? price >= a.target : price <= a.target);
const hitMessage = (a, price) =>
  `O preço atual (${fmt(price)}) já está ${a.condition === 'above' ? 'igual ou acima' : 'igual ou abaixo'} do limite (${fmt(a.target)}). Escolhe um limite que ainda não tenha sido atingido.`;

async function tick() {
  const used = new Set(state.alerts.map((a) => a.symbol));
  for (const [s, v] of prices) if (!used.has(s) && Date.now() - (v.at ?? v.errorAt ?? 0) > 10 * 60_000) prices.delete(s);
  for (const [ip, f] of failures) if (Date.now() > f.until) failures.delete(ip);

  const active = state.alerts.filter((a) => a.status === 'active');
  if (!active.length) return;
  await refreshPrices([...new Set(active.map((a) => a.symbol))]);
  lastPoll = Date.now();

  let dirty = false;
  for (const a of active) {
    const p = prices.get(a.symbol);
    if (!p || p.price == null || Date.now() - p.at > STALE_MS) continue; // sem preço fiável

    if (!isHit(a, p.price)) {
      if (!a.armed) {
        a.armed = true; // alerta repetível: voltou a ficar do lado "seguro"
        dirty = true;
      }
      continue;
    }
    if (!a.armed) continue;

    const cur = a.currency || p.currency || '';
    try {
      await notify({
        title: `${a.symbol} ${a.condition === 'above' ? 'acima de' : 'abaixo de'} ${fmt(a.target)}`,
        message: `Preço atual: ${fmt(p.price)}${cur ? ` ${cur}` : ''}${a.note ? `\n${a.note}` : ''}`,
        priority: 4,
        tags: ['bell', a.condition === 'above' ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend'],
      });
    } catch (e) {
      console.error(`Falha ao notificar (${a.symbol}):`, e.message); // tenta de novo no próximo ciclo
      continue;
    }
    a.armed = false;
    a.triggeredAt = Date.now();
    a.triggerPrice = p.price;
    a.triggerCount = (a.triggerCount || 0) + 1;
    if (!a.repeat) a.status = 'triggered';
    addHistory('alert', `${a.symbol} ${a.condition === 'above' ? '≥' : '≤'} ${fmt(a.target)}`, `Preço: ${fmt(p.price)}${cur ? ` ${cur}` : ''}`);
    dirty = true;
  }
  if (dirty) await persist();
}

async function loop() {
  try {
    await tick();
  } catch (e) {
    console.error('Erro no ciclo de verificação:', e);
  }
  setTimeout(loop, POLL_MS);
}

// ---------------------------------------------------------------- autenticação
const failures = new Map(); // ip -> { count, until }
const clientIp = (req) =>
  (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress;

function safeEqual(a, b) {
  const h = (v) => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}
function checkBlocked(ip) {
  const f = failures.get(ip);
  if (f && f.count >= 10 && Date.now() < f.until) throw new HttpError(429, 'Demasiadas tentativas. Tenta mais tarde.');
}
function registerFailure(ip) {
  const f = failures.get(ip);
  const cur = f && Date.now() < f.until ? f : { count: 0, until: 0 };
  cur.count += 1;
  cur.until = Date.now() + 10 * 60_000;
  failures.set(ip, cur);
}
function requireAuth(req) {
  const ip = clientIp(req);
  checkBlocked(ip);
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ') && safeEqual(h.slice(7), config.token)) {
    failures.delete(ip);
    return;
  }
  registerFailure(ip);
  throw new HttpError(401, 'Token inválido.');
}

// ---------------------------------------------------------------- HTTP
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let failed = false;
    req.on('data', (c) => {
      if (failed) return;
      size += c.length;
      if (size > limit) {
        failed = true;
        reject(new HttpError(413, 'Pedido demasiado grande.'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => !failed && resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJsonBody(req) {
  const text = await readBody(req);
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'JSON inválido.');
  }
}

function cleanInput(b, { partial = false } = {}) {
  const out = {};
  if (!partial || b.symbol !== undefined) {
    const symbol = String(b.symbol ?? '').trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol)) throw new HttpError(400, 'Símbolo inválido.');
    out.symbol = symbol;
  }
  if (!partial || b.condition !== undefined) {
    if (!['above', 'below'].includes(b.condition)) throw new HttpError(400, 'Condição inválida.');
    out.condition = b.condition;
  }
  if (!partial || b.target !== undefined) {
    const t = typeof b.target === 'string' ? Number(b.target.replace(/\s/g, '').replace(',', '.')) : Number(b.target);
    if (!Number.isFinite(t) || t <= 0) throw new HttpError(400, 'Limite inválido.');
    out.target = t;
  }
  if (b.note !== undefined) out.note = String(b.note).trim().slice(0, 120);
  if (b.repeat !== undefined) out.repeat = Boolean(b.repeat);
  return out;
}

function snapshot() {
  const used = new Set(state.alerts.map((a) => a.symbol));
  const pr = {};
  for (const [s, v] of prices) if (used.has(s)) pr[s] = v;
  return {
    alerts: state.alerts,
    prices: pr,
    history: state.history.slice(0, 30),
    config: {
      ntfyServer: NTFY_SERVER,
      ntfyTopic: config.ntfyTopic,
      webhookPath: `/webhook/${config.webhookSecret}`,
      pollSeconds: POLL_MS / 1000,
    },
    lastPoll,
    now: Date.now(),
  };
}

async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/health') return sendJson(res, 200, { ok: true });
  requireAuth(req);

  if (route === 'GET /api/state') return sendJson(res, 200, snapshot());

  if (route === 'GET /api/price') {
    const symbol = String(url.searchParams.get('symbol') || '').trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol)) throw new HttpError(400, 'Símbolo inválido.');
    const p = await priceOrThrow(symbol);
    return sendJson(res, 200, { price: p.price, currency: p.currency ?? null, name: p.name ?? null });
  }

  if (route === 'POST /api/test') {
    try {
      await notify({ title: 'Teste de notificação', message: 'Se estás a ler isto, as notificações estão a funcionar.', priority: 3, tags: ['white_check_mark'] });
    } catch (e) {
      throw new HttpError(502, `Não consegui enviar para o ntfy: ${e.message}`);
    }
    addHistory('test', 'Notificação de teste', 'Enviada com sucesso');
    await persist();
    return sendJson(res, 200, { ok: true });
  }

  if (route === 'POST /api/alerts') {
    if (state.alerts.length >= MAX_ALERTS) throw new HttpError(400, 'Limite de alertas atingido.');
    const input = cleanInput(await readJsonBody(req));
    const p = await priceOrThrow(input.symbol);
    if (isHit(input, p.price)) throw new HttpError(400, hitMessage(input, p.price));
    const alert = {
      id: crypto.randomUUID().slice(0, 8),
      symbol: input.symbol,
      name: p.name ?? null,
      currency: p.currency ?? null,
      condition: input.condition,
      target: input.target,
      repeat: input.repeat ?? false,
      note: input.note ?? '',
      status: 'active',
      armed: true,
      createdAt: Date.now(),
      createdPrice: p.price,
      triggeredAt: null,
      triggerPrice: null,
      triggerCount: 0,
    };
    state.alerts.push(alert);
    await persist();
    return sendJson(res, 201, alert);
  }

  const m = url.pathname.match(/^\/api\/alerts\/([\w-]+)$/);
  if (m) {
    const alert = state.alerts.find((a) => a.id === m[1]);
    if (!alert) throw new HttpError(404, 'Alerta não encontrado.');

    if (req.method === 'DELETE') {
      state.alerts = state.alerts.filter((a) => a !== alert);
      await persist();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      const patch = cleanInput(body, { partial: true });
      delete patch.symbol; // o símbolo não se altera
      if (body.status !== undefined && !['active', 'paused'].includes(body.status)) throw new HttpError(400, 'Estado inválido.');

      const changedLimit =
        (patch.target !== undefined && patch.target !== alert.target) ||
        (patch.condition !== undefined && patch.condition !== alert.condition);
      let status = body.status ?? alert.status;
      if (status === 'triggered' && changedLimit) status = 'active';

      const next = { ...alert, ...patch, status };
      if (status === 'active' && (alert.status !== 'active' || changedLimit)) {
        const p = await priceOrThrow(alert.symbol);
        if (isHit(next, p.price)) throw new HttpError(400, hitMessage(next, p.price));
        next.armed = true;
      }
      Object.assign(alert, next);
      await persist();
      return sendJson(res, 200, alert);
    }
  }

  throw new HttpError(404, 'Não encontrado.');
}

async function handleWebhook(req, res, pathname) {
  const ip = clientIp(req);
  checkBlocked(ip);
  const secret = decodeURIComponent(pathname.slice('/webhook/'.length));
  if (!safeEqual(secret, config.webhookSecret)) {
    registerFailure(ip);
    throw new HttpError(404, 'Não encontrado.');
  }
  const raw = (await readBody(req, 16 * 1024)).trim();
  if (!raw) throw new HttpError(400, 'Corpo vazio.');

  let title = 'TradingView';
  let message = raw;
  try {
    const j = JSON.parse(raw);
    if (j && typeof j === 'object') {
      title = String(j.title ?? title);
      message = String(j.message ?? j.text ?? raw);
    }
  } catch {
    /* texto simples */
  }
  title = title.slice(0, 100);
  message = message.slice(0, 500);

  // O TradingView cancela pedidos que demorem mais de 3 s: responde já e notifica a seguir.
  sendJson(res, 200, { ok: true });
  notify({ title, message, priority: 4, tags: ['chart_with_upwards_trend'] })
    .then(() => addHistory('webhook', title, message))
    .catch((e) => {
      console.error('Falha ao notificar webhook:', e.message);
      addHistory('error', 'Webhook recebido mas notificação falhou', e.message);
    })
    .finally(persist);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Método não permitido.');
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, 'Pedido inválido.');
  }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(403, 'Proibido.');
  let data;
  try {
    data = await readFile(file);
  } catch {
    throw new HttpError(404, 'Não encontrado.');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(req.method === 'HEAD' ? undefined : data);
}

const server = http.createServer(async (req, res) => {
  try {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
    );
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && url.pathname.startsWith('/webhook/')) return await handleWebhook(req, res, url.pathname);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return await serveStatic(req, res, url.pathname);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'Erro interno.' : e.message });
  }
});

server.listen(PORT, HOST, () => {
  const base = PUBLIC_URL || `http://localhost:${PORT}`;
  console.log(`Alertas de Preço a correr em ${base} (verificação a cada ${POLL_MS / 1000} s)`);
  if (created) {
    console.log('\n=== Primeira execução ===');
    console.log(`Token de acesso : ${config.token}`);
    console.log(`Tópico ntfy     : ${config.ntfyTopic}`);
    console.log(`Abre no telemóvel: ${base}/#t=${config.token}`);
    console.log(`(valores guardados em ${CONFIG_FILE})\n`);
  }
  loop();
});

process.on('unhandledRejection', (e) => console.error('Promessa rejeitada:', e));
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await saving;
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
