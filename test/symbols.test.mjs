import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSymbol } from '../providers.js';

const cases = [
  ['BINANCE:BTCUSDT', { provider: 'binance', id: 'BTCUSDT', quote: 'USDT' }],
  ['bybit:ethusdt', { provider: 'binance', id: 'ETHUSDT', quote: 'USDT' }],
  ['COINBASE:ETHUSD', { provider: 'coinbase', id: 'ETH-USD', quote: 'USD' }],
  ['KRAKEN:BTCEUR', { provider: 'coinbase', id: 'BTC-EUR', quote: 'EUR' }],
  ['NASDAQ:AAPL', { provider: 'yahoo', id: 'AAPL' }],
  ['NYSE:BRK.B', { provider: 'yahoo', id: 'BRK-B' }],
  ['FX:EURUSD', { provider: 'yahoo', id: 'EURUSD=X' }],
  ['TVC:SPX', { provider: 'yahoo', id: '^GSPC' }],
  ['OANDA:XAUUSD', { provider: 'yahoo', id: 'GC=F' }],
  ['XETR:SAP', { provider: 'yahoo', id: 'SAP.DE' }],
  ['LSE:VOD', { provider: 'yahoo', id: 'VOD.L' }],
  ['YAHOO:EDP.LS', { provider: 'yahoo', id: 'EDP.LS' }],
  ['AAPL', { provider: 'yahoo', id: 'AAPL' }],
];
for (const [input, expected] of cases) {
  test(`resolve ${input}`, () => assert.deepEqual(resolveSymbol(input), expected));
}

test('Euronext sugere o prefixo YAHOO com sufixo de praça', () => {
  assert.throws(() => resolveSymbol('EURONEXT:EDP'), /YAHOO:EDP\.LS/);
});
test('bolsa desconhecida dá erro com instruções', () => {
  assert.throws(() => resolveSymbol('XPTO:ABC'), /YAHOO:SIMBOLO/);
});
test('contratos perpétuos não são suportados', () => {
  assert.throws(() => resolveSymbol('BINANCE:BTCUSDT.P'), /perpétuos/);
});
