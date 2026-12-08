// Pré-carregado com `node --import` nos testes: substitui o fetch global para
// (1) devolver preços lidos de um ficheiro e (2) registar as notificações enviadas ao ntfy.
import { readFileSync, appendFileSync } from 'node:fs';

const realFetch = globalThis.fetch;

globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);

  if (process.env.NTFY_SERVER && url.startsWith(process.env.NTFY_SERVER)) {
    appendFileSync(process.env.MOCK_NTFY_LOG, `${init.body}\n`);
    return new Response('{}', { status: 200 });
  }

  const m = url.match(/ticker\/price\?symbol=([A-Z0-9]+)/);
  if (m) {
    const prices = JSON.parse(readFileSync(process.env.MOCK_PRICE_FILE, 'utf8'));
    if (!(m[1] in prices)) return new Response('{"code":-1121}', { status: 400 });
    return new Response(JSON.stringify({ symbol: m[1], price: String(prices[m[1]]) }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return realFetch(input, init);
};
