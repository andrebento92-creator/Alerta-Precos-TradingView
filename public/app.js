// Alertas de Preço — interface (JavaScript puro, sem dependências)
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const nf = (n) => new Intl.NumberFormat('pt-PT', { maximumFractionDigits: n >= 100 ? 2 : n >= 1 ? 4 : 8 }).format(n);
const pf = (n) => new Intl.NumberFormat('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
const rtf = new Intl.RelativeTimeFormat('pt-PT', { numeric: 'auto' });
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* sem armazenamento */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* sem armazenamento */ } },
};

let token = store.get('token');
let data = null;
let editing = null;
let previewPrice = null;
let previewTimer = null;
let pollTimer = null;
let installEvent = null;
let toastTimer = null;

function ago(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 45) return 'agora mesmo';
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
  return rtf.format(-Math.round(s / 86400), 'day');
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  try { if (!t.matches(':popover-open')) t.showPopover(); } catch { /* sem suporte a popover */ }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    try { t.hidePopover(); } catch { /* sem suporte a popover */ }
    t.textContent = '';
  }, 3500);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error || `Erro ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

// ---------------------------------------------------------------- sessão
function showLogin() {
  $('#main').hidden = true;
  $('#login').hidden = false;
  clearInterval(pollTimer);
}
function showMain() {
  $('#login').hidden = true;
  $('#main').hidden = false;
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (!document.hidden) refresh(); }, 10_000);
}
function logout() {
  store.del('token');
  token = null;
  data = null;
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  showLogin();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  token = $('#login-token').value.trim();
  $('#login-error').textContent = '';
  try {
    data = await api('/api/state');
    store.set('token', token);
    $('#login-token').value = '';
    showMain();
    setConn(true);
    render();
  } catch (err) {
    $('#login-error').textContent = err.status === 401 ? 'Token inválido.' : err.message;
  }
});

async function refresh() {
  try {
    data = await api('/api/state');
    setConn(true);
    render();
  } catch (err) {
    if (err.status === 401) return logout();
    setConn(false);
  }
}
function setConn(ok) {
  const c = $('#conn');
  c.className = `conn ${ok ? 'ok' : 'bad'}`;
  c.title = ok ? 'Ligado ao servidor' : 'Sem ligação ao servidor';
}

// ---------------------------------------------------------------- listas
const ORDER = { active: 0, paused: 1, triggered: 2 };
const BADGE = { active: ['Ativo', 'ok'], paused: ['Pausado', 'off'], triggered: ['Disparado', 'hit'] };
const ICON = { alert: '🔔', webhook: '📈', test: '🧪', error: '⚠️' };

function render() {
  const list = [...data.alerts].sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.createdAt - a.createdAt);
  $('#alerts').innerHTML = list.length
    ? list.map(cardHtml).join('')
    : '<div class="empty"><p>Ainda não tens alertas.</p><p class="muted">Toca em <strong>+</strong> para criar o primeiro.</p></div>';

  $('#history').innerHTML = data.history.length
    ? data.history
        .map(
          (i) => `<div class="hist"><span class="hi">${ICON[i.type] || '•'}</span><div>
            <div class="ht">${esc(i.title)}</div>
            <div class="muted small">${esc(i.message)} · ${ago(i.at)}</div></div></div>`,
        )
        .join('')
    : '<p class="muted small">Sem eventos ainda.</p>';
}

function cardHtml(a) {
  const p = data.prices[a.symbol];
  const price = p?.price;
  const cur = esc(a.currency || p?.currency || '');
  const [badgeText, badgeCls] = BADGE[a.status];
  const stale = p?.at != null && data.now - p.at > 3 * data.config.pollSeconds * 1000 + 30_000;

  let status;
  if (a.status === 'triggered') status = `Disparou ${ago(a.triggeredAt)} a ${nf(a.triggerPrice)} ${cur}`;
  else if (price != null) status = `${pf(Math.abs(((a.target - price) / price) * 100))}% até ao limite${stale ? ' · preço desatualizado' : ''}`;
  else status = 'A obter preço…';

  let bar = '';
  if (a.status !== 'triggered' && price != null && a.createdPrice && a.target !== a.createdPrice) {
    const prog = Math.min(1, Math.max(0, (price - a.createdPrice) / (a.target - a.createdPrice)));
    bar = `<div class="bar"><i style="width:${(prog * 100).toFixed(1)}%"></i></div>`;
  }

  const toggle =
    a.status === 'active'
      ? '<button class="btn small" data-action="toggle" data-next="paused" data-id="ID">Pausar</button>'
      : `<button class="btn small" data-action="toggle" data-next="active" data-id="ID">${a.status === 'triggered' ? 'Reativar' : 'Retomar'}</button>`;

  return `<article class="card ${a.status}">
    <div class="card-top">
      <div><div class="sym">${esc(a.symbol)}</div>${a.name ? `<div class="muted small">${esc(a.name)}</div>` : ''}</div>
      <span class="badge ${badgeCls}">${badgeText}</span>
    </div>
    <div class="price">${price != null ? nf(price) : '—'} <span class="cur">${cur}</span></div>
    <div class="target">Aviso se <strong>${a.condition === 'above' ? '≥' : '≤'} ${nf(a.target)}</strong>${a.repeat ? '<span class="tag">repetir</span>' : ''}</div>
    ${bar}
    <div class="muted small">${status}</div>
    ${a.note ? `<div class="note">${esc(a.note)}</div>` : ''}
    ${p?.error ? `<p class="warn">⚠️ ${esc(p.error)}</p>` : ''}
    <div class="card-actions">
      ${toggle.replace('ID', esc(a.id))}
      <button class="btn small" data-action="edit" data-id="${esc(a.id)}">Editar</button>
    </div>
  </article>`;
}

$('#alerts').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const a = data.alerts.find((x) => x.id === btn.dataset.id);
  if (!a) return;
  if (btn.dataset.action === 'edit') return openAlert(a);
  try {
    await api(`/api/alerts/${a.id}`, { method: 'PATCH', body: { status: btn.dataset.next } });
    await refresh();
  } catch (err) {
    toast(err.message);
  }
});

// ---------------------------------------------------------------- formulário de alerta
const form = $('#alert-form');
const setPreview = (text, cls = '') => {
  const el = $('#preview');
  el.textContent = text;
  el.className = `preview muted ${cls}`.trim();
};

function openAlert(a = null) {
  editing = a;
  previewPrice = null;
  $('#alert-title').textContent = a ? 'Editar alerta' : 'Novo alerta';
  $('#f-symbol').value = a?.symbol ?? '';
  $('#f-symbol').readOnly = !!a;
  form.elements.condition.value = a?.condition ?? 'above';
  $('#f-target').value = a ? String(a.target) : '';
  $('#f-note').value = a?.note ?? '';
  $('#f-repeat').checked = !!a?.repeat;
  $('#form-error').textContent = '';
  $('#btn-delete').hidden = !a;
  $('#chips').classList.add('disabled');
  setPreview(a ? 'A obter preço…' : 'Formato do TradingView: BOLSA:SÍMBOLO');
  $('#sheet-alert').showModal();
  if (a) loadPreview(a.symbol);
}

async function loadPreview(symbol) {
  const same = () => $('#f-symbol').value.trim().toUpperCase() === symbol.toUpperCase();
  try {
    const p = await api(`/api/price?symbol=${encodeURIComponent(symbol)}`);
    if (!same()) return; // resposta de uma pesquisa antiga
    previewPrice = p.price;
    setPreview(`${nf(p.price)} ${p.currency || ''}${p.name ? ` · ${p.name}` : ''}`, 'ok');
    $('#chips').classList.remove('disabled');
  } catch (err) {
    if (same()) setPreview(err.message, 'bad');
  }
}

$('#f-symbol').addEventListener('input', () => {
  clearTimeout(previewTimer);
  previewPrice = null;
  $('#chips').classList.add('disabled');
  const s = $('#f-symbol').value.trim();
  if (!s) return setPreview('Formato do TradingView: BOLSA:SÍMBOLO');
  setPreview('A procurar…');
  previewTimer = setTimeout(() => loadPreview(s), 600);
});

$('#chips').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-pct]');
  if (!b || previewPrice == null) return;
  const pct = Number(b.dataset.pct);
  $('#f-target').value = String(Number((previewPrice * (1 + pct / 100)).toPrecision(6)));
  form.elements.condition.value = pct > 0 ? 'above' : 'below';
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#form-error');
  err.textContent = '';
  const target = Number($('#f-target').value.replace(/\s/g, '').replace(',', '.'));
  if (!Number.isFinite(target) || target <= 0) {
    err.textContent = 'Indica um limite válido.';
    return;
  }
  const body = { condition: form.elements.condition.value, target, note: $('#f-note').value, repeat: $('#f-repeat').checked };
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    if (editing) await api(`/api/alerts/${editing.id}`, { method: 'PATCH', body });
    else await api('/api/alerts', { method: 'POST', body: { ...body, symbol: $('#f-symbol').value } });
    $('#sheet-alert').close();
    await refresh();
    toast('Alerta guardado');
  } catch (er) {
    err.textContent = er.message;
  } finally {
    submit.disabled = false;
  }
});

$('#btn-delete').addEventListener('click', async () => {
  if (!editing || !confirm(`Apagar o alerta de ${editing.symbol}?`)) return;
  try {
    await api(`/api/alerts/${editing.id}`, { method: 'DELETE' });
    $('#sheet-alert').close();
    await refresh();
    toast('Alerta apagado');
  } catch (er) {
    $('#form-error').textContent = er.message;
  }
});

$('#fab').addEventListener('click', () => openAlert());

// ---------------------------------------------------------------- definições
$('#btn-settings').addEventListener('click', () => {
  if (!data) return;
  const c = data.config;
  const custom = c.ntfyServer !== 'https://ntfy.sh';
  $('#s-topic').textContent = c.ntfyTopic;
  $('#s-server').hidden = !custom;
  $('#s-server').textContent = custom ? `Servidor ntfy: ${c.ntfyServer}` : '';
  $('#s-webhook').textContent = location.origin + c.webhookPath;
  $('#s-poll').textContent = `O servidor verifica os preços a cada ${c.pollSeconds} s.`;
  $('#btn-install').hidden = !installEvent;
  $('#sheet-settings').showModal();
});

$('#btn-test').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try {
    await api('/api/test', { method: 'POST' });
    toast('Enviada. Verifica o telemóvel.');
    refresh();
  } catch (err) {
    toast(err.message);
  } finally {
    e.target.disabled = false;
  }
});

$('#btn-logout').addEventListener('click', logout);

$('#btn-install').addEventListener('click', async () => {
  if (!installEvent) return;
  installEvent.prompt();
  installEvent = null;
  $('#btn-install').hidden = true;
});
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
});

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea'); // alternativa quando não há HTTPS
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast('Copiado');
}

document.addEventListener('click', (e) => {
  const close = e.target.closest('[data-close]');
  if (close) return close.closest('dialog').close();
  const copy = e.target.closest('[data-copy]');
  if (copy) return copyText($(`#${copy.dataset.copy}`).textContent);
  if (e.target instanceof HTMLDialogElement) e.target.close(); // toque fora da folha
});

document.addEventListener('visibilitychange', () => { if (!document.hidden && token) refresh(); });

// ---------------------------------------------------------------- arranque
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Ligação rápida: https://servidor/#t=TOKEN (o token não vai para o servidor, fica só no fragmento)
const hashToken = new URLSearchParams(location.hash.slice(1)).get('t');
if (hashToken) {
  token = hashToken;
  store.set('token', hashToken);
  history.replaceState(null, '', location.pathname);
}
if (token) {
  showMain();
  refresh();
} else {
  showLogin();
}
