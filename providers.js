// Resolução de símbolos (formato TradingView) e obtenção de preços.
// O TradingView não tem API pública de preços, por isso os preços vêm de fontes abertas:
//   Binance / Coinbase (cripto) e Yahoo Finance (ações, índices, forex, matérias-primas).

const UA = 'Mozilla/5.0 (compatible; alertas-preco/1.0)';

export class SymbolError extends Error {}

const QUOTES = ['USDT', 'USDC', 'FDUSD', 'BUSD', 'USD', 'EUR', 'GBP', 'BTC', 'ETH', 'BNB'];
const PAIR_RE = new RegExp(`^([A-Z0-9]+?)(${QUOTES.join('|')})$`);
const splitPair = (s) => {
  const m = s.match(PAIR_RE);
  return m ? { base: m[1], quote: m[2] } : null;
};

// Índices, matérias-primas e outros símbolos do TradingView com correspondência direta no Yahoo.
// Nota: ouro, prata e petróleo usam futuros, que podem diferir ligeiramente do preço spot.
const SPECIAL = new Map(
  Object.entries({
    'SP:SPX': '^GSPC', 'TVC:SPX': '^GSPC', 'FOREXCOM:SPXUSD': '^GSPC',
    'TVC:DJI': '^DJI', 'DJ:DJI': '^DJI', 'FOREXCOM:DJI': '^DJI',
    'NASDAQ:NDX': '^NDX', 'TVC:NDX': '^NDX', 'NASDAQ:IXIC': '^IXIC', 'TVC:IXIC': '^IXIC',
    'TVC:RUT': '^RUT', 'TVC:VIX': '^VIX', 'CBOE:VIX': '^VIX',
    'TVC:DAX': '^GDAXI', 'XETR:DAX': '^GDAXI', 'TVC:UKX': '^FTSE', 'FTSE:UKX': '^FTSE',
    'TVC:CAC40': '^FCHI', 'TVC:NI225': '^N225', 'TVC:HSI': '^HSI',
    'TVC:DXY': 'DX-Y.NYB',
    'TVC:GOLD': 'GC=F', 'OANDA:XAUUSD': 'GC=F', 'FOREXCOM:XAUUSD': 'GC=F', 'COMEX:GC1!': 'GC=F',
    'TVC:SILVER': 'SI=F', 'OANDA:XAGUSD': 'SI=F', 'FOREXCOM:XAGUSD': 'SI=F', 'COMEX:SI1!': 'SI=F',
    'TVC:USOIL': 'CL=F', 'NYMEX:CL1!': 'CL=F', 'TVC:UKOIL': 'BZ=F', 'NYMEX:BZ1!': 'BZ=F',
    'NYMEX:NG1!': 'NG=F', 'COMEX:HG1!': 'HG=F',
  }),
);

const BINANCE_LIKE = new Set(['BINANCE', 'BYBIT', 'OKX', 'BITGET', 'KUCOIN', 'MEXC']);
const COINBASE_LIKE = new Set(['COINBASE', 'KRAKEN', 'BITSTAMP', 'BITFINEX', 'GEMINI']);
const FX_EXCH = new Set(['FX', 'FX_IDC', 'OANDA', 'FOREXCOM', 'SAXO', 'PEPPERSTONE', 'CAPITALCOM', 'ICMARKETS', 'EIGHTCAP', 'FXCM']);
const US_EXCH = new Set(['NASDAQ', 'NYSE', 'AMEX', 'NYSEARCA', 'ARCA', 'BATS', 'OTC']);
const SUFFIX = {
  XETR: '.DE', FWB: '.F', LSE: '.L', MIL: '.MI', BME: '.MC', SIX: '.SW', TSX: '.TO', TSXV: '.V',
  ASX: '.AX', HKEX: '.HK', TSE: '.T', NSE: '.NS', BSE: '.BO', OMXSTO: '.ST', OMXCOP: '.CO',
  OMXHEX: '.HE', OSL: '.OL', GPW: '.WA', BMFBOVESPA: '.SA', BVMF: '.SA',
};

/** Converte um símbolo no formato do TradingView (BOLSA:SÍMBOLO) para uma fonte de preços. */
export function resolveSymbol(input) {
  const raw = String(input).trim().toUpperCase();
  const i = raw.indexOf(':');
  const exch = i === -1 ? '' : raw.slice(0, i);
  const sym = i === -1 ? raw : raw.slice(i + 1);
  if (!sym) throw new SymbolError('Símbolo vazio.');

  // Sem bolsa, ou prefixo YAHOO: usa o ticker do Yahoo tal como está (ex.: AAPL, EDP.LS, BTC-USD)
  if (exch === '' || exch === 'YAHOO') return { provider: 'yahoo', id: sym };
  if (SPECIAL.has(raw)) return { provider: 'yahoo', id: SPECIAL.get(raw) };

  if (BINANCE_LIKE.has(exch)) {
    if (sym.endsWith('.P')) throw new SymbolError('Contratos perpétuos (.P) não são suportados.');
    return { provider: 'binance', id: sym, quote: splitPair(sym)?.quote };
  }
  if (COINBASE_LIKE.has(exch)) {
    const p = splitPair(sym);
    if (!p) throw new SymbolError(`Não percebi o par "${sym}". Exemplo: ${exch}:BTCUSD.`);
    return { provider: 'coinbase', id: `${p.base}-${p.quote}`, quote: p.quote };
  }
  if (FX_EXCH.has(exch) && /^[A-Z]{6}$/.test(sym)) return { provider: 'yahoo', id: `${sym}=X` };
  if (US_EXCH.has(exch)) return { provider: 'yahoo', id: sym.replace(/\./g, '-') };
  if (SUFFIX[exch]) return { provider: 'yahoo', id: sym + SUFFIX[exch] };

  if (exch === 'EURONEXT') {
    throw new SymbolError(
      `A Euronext tem várias praças. Usa YAHOO:${sym}.LS (Lisboa), .PA (Paris), .AS (Amesterdão) ou .BR (Bruxelas).`,
    );
  }
  throw new SymbolError(`Não consigo resolver "${raw}" automaticamente. Usa o formato YAHOO:SIMBOLO (ex.: YAHOO:EDP.LS).`);
}

async function getJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function binance(id) {
  let lastErr;
  for (const host of ['https://data-api.binance.vision', 'https://api.binance.com']) {
    try {
      const j = await getJson(`${host}/api/v3/ticker/price?symbol=${encodeURIComponent(id)}`);
      return Number(j.price);
    } catch (e) {
      if (e.status === 400) throw new Error('Símbolo não encontrado na Binance.');
      lastErr = e;
    }
  }
  throw lastErr;
}

async function coinbase(id) {
  try {
    const j = await getJson(`https://api.coinbase.com/v2/prices/${encodeURIComponent(id)}/spot`);
    return Number(j.data.amount);
  } catch (e) {
    if (e.status === 404) throw new Error('Par não encontrado na Coinbase.');
    throw e;
  }
}

async function yahoo(id) {
  let j;
  try {
    j = await getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(id)}?interval=1m&range=1d`);
  } catch (e) {
    if (e.status === 404) throw new Error(`Símbolo "${id}" não encontrado no Yahoo Finance.`);
    throw e;
  }
  const meta = j?.chart?.result?.[0]?.meta;
  const price = meta?.regularMarketPrice;
  if (!Number.isFinite(price)) throw new Error(`Sem preço disponível para "${id}".`);
  return { price, currency: meta.currency ?? null, name: meta.longName || meta.shortName || meta.symbol || null };
}

/** Devolve { price, currency, name, source } para um símbolo no formato do TradingView. */
export async function fetchPrice(symbol) {
  const r = resolveSymbol(symbol);
  let out;
  if (r.provider === 'binance') out = { price: await binance(r.id), currency: r.quote ?? null };
  else if (r.provider === 'coinbase') out = { price: await coinbase(r.id), currency: r.quote ?? null };
  else out = await yahoo(r.id);
  if (!Number.isFinite(out.price)) throw new Error('Resposta sem preço.');
  return { ...out, source: r.provider };
}
