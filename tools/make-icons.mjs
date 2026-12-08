// Gera os ícones PNG da PWA, sem dependências. Uso: node tools/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
mkdirSync(OUT, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, body) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const td = Buffer.concat([Buffer.from(type), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(S, rgba) {
  const stride = S * 4 + 1;
  const raw = Buffer.alloc(stride * S);
  for (let y = 0; y < S; y++) rgba.copy(raw, y * stride + 1, y * S * 4, (y + 1) * S * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(S, 0);
  ihdr.writeUInt32BE(S, 4);
  ihdr[8] = 8; // 8 bits por canal
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));
function segDist(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = clamp01(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// Linha de tendência a subir até uma linha tracejada (o limite), com um ponto no encontro.
function draw(S, { rounded, scale }) {
  const out = Buffer.alloc(S * S * 4);
  const P = ([x, y]) => [(0.5 + (x - 0.5) * scale) * S, (0.5 + (y - 0.5) * scale) * S];
  const trend = [[0.22, 0.68], [0.4, 0.5], [0.52, 0.6], [0.76, 0.34]].map(P);
  const limitY = trend[3][1];
  const x0 = P([0.2, 0])[0];
  const x1 = P([0.8, 0])[0];
  const dash = S * 0.035 * scale;
  const gap = S * 0.025 * scale;
  const dashes = [];
  for (let x = x0; x < x1; x += dash + gap) dashes.push([[x, limitY], [Math.min(x + dash, x1), limitY]]);
  const wTrend = S * 0.065 * scale;
  const wLimit = S * 0.016 * scale;
  const dotR = S * 0.065 * scale;
  const cov = (d, r) => clamp01(r - d + 0.5);

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const t = (px + py) / (2 * S);
      let c = [15 + 12 * t, 20 + 19 * t, 25 + 28 * t];
      let alpha = 1;
      if (rounded) {
        const r = S * 0.22;
        const qx = Math.abs(px - S / 2) - (S / 2 - r);
        const qy = Math.abs(py - S / 2) - (S / 2 - r);
        const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
        alpha = clamp01(0.5 - d);
      }
      const mix = (col, k) => { c = c.map((v, i) => v * (1 - k) + col[i] * k); };

      let kd = 0;
      for (const [A, B] of dashes) kd = Math.max(kd, cov(segDist(px, py, A, B), wLimit / 2));
      mix([245, 158, 11], kd * 0.9);

      let kt = 0;
      for (let i = 0; i < 3; i++) kt = Math.max(kt, cov(segDist(px, py, trend[i], trend[i + 1]), wTrend / 2));
      mix([34, 197, 94], kt);

      mix([245, 158, 11], cov(Math.hypot(px - trend[3][0], py - trend[3][1]), dotR));

      const o = (y * S + x) * 4;
      out[o] = Math.round(c[0]);
      out[o + 1] = Math.round(c[1]);
      out[o + 2] = Math.round(c[2]);
      out[o + 3] = Math.round(alpha * 255);
    }
  }
  return out;
}

const files = [
  ['icon-192.png', 192, { rounded: true, scale: 1 }],
  ['icon-512.png', 512, { rounded: true, scale: 1 }],
  ['maskable-512.png', 512, { rounded: false, scale: 0.72 }], // zona segura para ícones adaptativos do Android
];
for (const [name, size, opts] of files) {
  writeFileSync(path.join(OUT, name), encodePng(size, draw(size, opts)));
  console.log('gerado', name);
}
