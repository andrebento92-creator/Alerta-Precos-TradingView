// Teste ponta a ponta: arranca o servidor real com preços e ntfy simulados.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = mkdtempSync(path.join(tmpdir(), 'alertas-'));
const PRICE_FILE = path.join(TMP, 'prices.json');
const NTFY_LOG = path.join(TMP, 'ntfy.log');
const PORT = 39000 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'token-de-teste-123456';
const SECRET = 'segredo-webhook-123456';
let proc;

const setPrice = (p) => writeFileSync(PRICE_FILE, JSON.stringify(p));
const sent = () =>
  existsSync(NTFY_LOG) ? readFileSync(NTFY_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 10_000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await cond()) return true;
    await sleep(150);
  }
  return false;
}
async function api(p, { method = 'GET', body, token = TOKEN } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
const state = async () => (await api('/api/state')).json;
const byId = async (id) => (await state()).alerts.find((a) => a.id === id);

function start() {
  proc = spawn(process.execPath, ['--import', path.join(ROOT, 'test', 'mock-fetch.mjs'), 'server.js'], {
    cwd: ROOT,
    stdio: 'ignore',
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: path.join(TMP, 'data'),
      APP_TOKEN: TOKEN,
      WEBHOOK_SECRET: SECRET,
      POLL_SECONDS: '2',
      NTFY_SERVER: 'http://ntfy.mock',
      NTFY_TOPIC: 'topico-teste',
      MOCK_PRICE_FILE: PRICE_FILE,
      MOCK_NTFY_LOG: NTFY_LOG,
    },
  });
  return waitFor(async () => {
    try {
      return (await fetch(`${BASE}/api/health`)).ok;
    } catch {
      return false;
    }
  });
}
async function stop() {
  if (!proc) return;
  const p = proc;
  proc = null;
  p.kill('SIGTERM');
  await new Promise((r) => p.once('exit', r));
}
after(async () => {
  await stop();
  rmSync(TMP, { recursive: true, force: true });
});

let alertOnce;
let alertRepeat;

test('arranca e responde ao health check', async () => {
  setPrice({ BTCUSDT: 90000 });
  assert.ok(await start(), 'servidor não arrancou');
});

test('autenticação', async () => {
  assert.equal((await api('/api/state', { token: null })).status, 401);
  assert.equal((await api('/api/state', { token: 'errado' })).status, 401);
  const ok = await api('/api/state');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.alerts, []);
  assert.equal(ok.json.config.ntfyTopic, 'topico-teste');
});

test('ficheiros estáticos e proteção contra path traversal', async () => {
  const home = await fetch(`${BASE}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Alertas de Preço/);
  assert.equal((await fetch(`${BASE}/manifest.webmanifest`)).status, 200);
  // O fetch normaliza "%2e%2e"; um pedido em bruto garante que o servidor recebe mesmo a tentativa.
  const status = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/..%2fserver.js' }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(status, 403);
});

test('validação de alertas', async () => {
  const bad = (body) => api('/api/alerts', { method: 'POST', body });
  assert.equal((await bad({ symbol: 'BTC USD', condition: 'above', target: 1 })).status, 400);
  assert.equal((await bad({ symbol: 'BINANCE:BTCUSDT', condition: 'x', target: 1 })).status, 400);
  assert.equal((await bad({ symbol: 'BINANCE:BTCUSDT', condition: 'above', target: -5 })).status, 400);
  const unknown = await bad({ symbol: 'BINANCE:NOPEUSDT', condition: 'above', target: 1 });
  assert.equal(unknown.status, 400);
  assert.match(unknown.json.error, /não encontrado/i);
});

test('cria alerta e mostra o preço atual', async () => {
  const r = await api('/api/alerts', { method: 'POST', body: { symbol: 'binance:btcusdt', condition: 'above', target: '100000' } });
  assert.equal(r.status, 201);
  alertOnce = r.json.id;
  assert.equal(r.json.symbol, 'BINANCE:BTCUSDT');
  assert.equal(r.json.currency, 'USDT');
  const s = await state();
  assert.equal(s.prices['BINANCE:BTCUSDT'].price, 90000);
});

test('recusa alerta cujo limite já foi atingido', async () => {
  const r = await api('/api/alerts', { method: 'POST', body: { symbol: 'BINANCE:BTCUSDT', condition: 'below', target: 95000 } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /já está/);
});

test('dispara uma única vez quando o limite é atingido', async () => {
  setPrice({ BTCUSDT: 100500 });
  assert.ok(await waitFor(async () => (await byId(alertOnce)).status === 'triggered'), 'alerta não disparou');
  const msgs = sent();
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].topic, 'topico-teste');
  assert.match(msgs[0].title, /BINANCE:BTCUSDT acima de/);
  assert.match(msgs[0].message, /100\s500/); // pt-PT separa milhares com espaço
  await sleep(2600); // mais de um ciclo
  assert.equal(sent().length, 1, 'não deve repetir a notificação');
});

test('reativar só é possível se o preço já saiu do limite', async () => {
  const again = await api(`/api/alerts/${alertOnce}`, { method: 'PATCH', body: { status: 'active' } });
  assert.equal(again.status, 400);
  const moved = await api(`/api/alerts/${alertOnce}`, { method: 'PATCH', body: { target: 110000 } });
  assert.equal(moved.status, 200);
  assert.equal(moved.json.status, 'active');
  assert.equal(moved.json.armed, true);
});

test('alerta repetível volta a disparar depois de sair e voltar a cruzar', async () => {
  const r = await api('/api/alerts', { method: 'POST', body: { symbol: 'BINANCE:BTCUSDT', condition: 'below', target: 95000, repeat: true, note: 'zona de compra' } });
  assert.equal(r.status, 201);
  alertRepeat = r.json.id;
  const base = sent().length;

  setPrice({ BTCUSDT: 94000 });
  assert.ok(await waitFor(() => sent().length === base + 1), '1.º disparo em falta');
  assert.match(sent().at(-1).message, /zona de compra/);
  const a = await byId(alertRepeat);
  assert.equal(a.status, 'active');
  assert.equal(a.armed, false);

  await sleep(2600);
  assert.equal(sent().length, base + 1, 'sem repetição enquanto o preço fica abaixo');

  setPrice({ BTCUSDT: 96000 });
  assert.ok(await waitFor(async () => (await byId(alertRepeat)).armed === true), 'não voltou a armar');
  setPrice({ BTCUSDT: 94000 });
  assert.ok(await waitFor(() => sent().length === base + 2), '2.º disparo em falta');
  assert.equal((await byId(alertRepeat)).triggerCount, 2);
});

test('pausar impede o disparo', async () => {
  assert.equal((await api(`/api/alerts/${alertRepeat}`, { method: 'PATCH', body: { status: 'paused' } })).status, 200);
  setPrice({ BTCUSDT: 96000 });
  await sleep(2600);
  setPrice({ BTCUSDT: 90000 });
  const base = sent().length;
  await sleep(2600);
  assert.equal(sent().length, base);
});

test('webhook do TradingView', async () => {
  const base = sent().length;
  assert.equal((await fetch(`${BASE}/webhook/segredo-errado`, { method: 'POST', body: 'x' })).status, 404);

  const text = await fetch(`${BASE}/webhook/${SECRET}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'BTCUSD cruzou 100k' });
  assert.equal(text.status, 200);
  assert.ok(await waitFor(() => sent().length === base + 1));
  assert.equal(sent().at(-1).title, 'TradingView');
  assert.equal(sent().at(-1).message, 'BTCUSD cruzou 100k');

  const json = await fetch(`${BASE}/webhook/${SECRET}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'ETHUSD', message: 'RSI > 70' }) });
  assert.equal(json.status, 200);
  assert.ok(await waitFor(() => sent().length === base + 2));
  assert.equal(sent().at(-1).title, 'ETHUSD');
  assert.equal(sent().at(-1).message, 'RSI > 70');
});

test('notificação de teste', async () => {
  const base = sent().length;
  assert.equal((await api('/api/test', { method: 'POST' })).status, 200);
  assert.equal(sent().length, base + 1);
});

test('os dados sobrevivem a um reinício', async () => {
  const before = (await state()).alerts.map((a) => a.id).sort();
  await stop();
  assert.ok(await start(), 'servidor não voltou a arrancar');
  const after = await state();
  assert.deepEqual(after.alerts.map((a) => a.id).sort(), before);
  assert.ok(after.history.length >= 4);
});

test('apagar alerta', async () => {
  assert.equal((await api(`/api/alerts/${alertOnce}`, { method: 'DELETE' })).status, 200);
  assert.equal(await byId(alertOnce), undefined);
  assert.equal((await api(`/api/alerts/${alertOnce}`, { method: 'DELETE' })).status, 404);
});
