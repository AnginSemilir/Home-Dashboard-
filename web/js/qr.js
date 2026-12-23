// SPDX-License-Identifier: AGPL-3.0-only
// A QR code for a short link (Settings → Radiators → Use on a phone), made here so the link, which holds the access
// key, never goes to a QR website. Byte mode, medium error correction, versions 1 to 15 (up to 412 bytes): ISO/IEC 18004.

const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24]; // error-correction bytes in each block, by version
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10];
const ALIGN = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70]];

const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x = (x << 1) ^ (x & 0x80 ? 0x11d : 0); }
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** The error-correction bytes for a block of data (Reed–Solomon). */
function remainder(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) gen = [...gen, 0].map((c, j) => c ^ (j ? mul(gen[j - 1], EXP[i]) : 0));
  const rem = new Array(n).fill(0);
  for (const b of data) {
    const f = b ^ rem.shift();
    rem.push(0);
    for (let j = 0; j < n; j++) rem[j] ^= mul(gen[j + 1], f);
  }
  return rem;
}

/** How many bytes (data and error correction) a version holds. */
function capacity(v) {
  let bits = (16 * v + 128) * v + 64;
  if (v >= 2) { const n = ALIGN[v].length; bits -= (25 * n - 10) * n - 55; if (v >= 7) bits -= 36; }
  return bits >> 3;
}

const bch = (value, poly, bits) => { let r = value; for (let i = 0; i < bits; i++) r = (r << 1) ^ ((r >> (bits - 1)) * poly); return (value << bits) | r; };
const MASKS = [(r, c) => (r + c) % 2, (r) => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2, (r, c) => ((r * c) % 2) + ((r * c) % 3), (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2];

/** How hard a pattern is to scan: long runs, solid squares, shapes like the corner marks, too dark or too light. */
function penalty(m) {
  const n = m.length;
  let p = 0, dark = 0;
  const lines = [...m, ...m.map((_, c) => m.map((row) => row[c]))];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= n; i++) {
      if (i < n && line[i] === line[i - 1]) run++;
      else { if (run >= 5) p += run - 2; run = 1; }
    }
    const s = line.map(Number).join('');
    for (let i = 0; i + 11 <= n; i++) { const x = s.slice(i, i + 11); if (x === '10111010000' || x === '00001011101') p += 40; }
  }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    dark += m[r][c];
    if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) p += 3;
  }
  return p + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}

/** The code for a text, as rows of true (dark) and false. */
export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  let v = 1;
  const room = (x) => capacity(x) - ECC[x] * BLOCKS[x];
  while (v < ECC.length && bytes.length + (v < 10 ? 2 : 3) > room(v)) v++;
  if (v === ECC.length) throw new Error('Too long for a QR code');

  // The bytes: a header, the text, padding; then split into blocks, each with its error correction, and interleaved.
  let bits = `0100${bytes.length.toString(2).padStart(v < 10 ? 8 : 16, '0')}${bytes.map((b) => b.toString(2).padStart(8, '0')).join('')}0000`;
  bits = bits.slice(0, room(v) * 8);
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
  for (let pad = 0xec; data.length < room(v); pad ^= 0xec ^ 0x11) data.push(pad);
  const short = Math.floor(room(v) / BLOCKS[v]), longer = room(v) % BLOCKS[v], blocks = [];
  for (let i = 0, at = 0; i < BLOCKS[v]; i++) { const len = short + (i >= BLOCKS[v] - longer ? 1 : 0); blocks.push(data.slice(at, at + len)); at += len; }
  const checks = blocks.map((b) => remainder(b, ECC[v])), all = [];
  for (let i = 0; i <= short; i++) for (const b of blocks) if (i < b.length) all.push(b[i]);
  for (let i = 0; i < ECC[v]; i++) for (const c of checks) all.push(c[i]);

  // The fixed parts (null: still free).
  const n = 17 + 4 * v, base = Array.from({ length: n }, () => new Array(n).fill(null));
  const set = (r, c, on) => { if (r >= 0 && r < n && c >= 0 && c < n) base[r][c] = on; };
  for (let i = 0; i < n; i++) { base[6][i] = i % 2 === 0; base[i][6] = i % 2 === 0; }
  for (const [r, c] of [[3, 3], [3, n - 4], [n - 4, 3]]) for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); set(r + y, c + x, d !== 2 && d !== 4); }
  const spots = ALIGN[v], last = spots.at(-1);
  for (const r of spots) for (const c of spots) {
    if ((r === 6 && c === 6) || (r === 6 && c === last) || (r === last && c === 6)) continue;
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(r + y, c + x, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  }
  const format = (m, mask) => {
    const f = bch(mask, 0x537, 10) ^ 0x5412, bit = (i) => ((f >> i) & 1) === 1; // medium correction is 00
    for (let i = 0; i <= 5; i++) m[i][8] = bit(i);
    m[7][8] = bit(6); m[8][8] = bit(7); m[8][7] = bit(8);
    for (let i = 9; i < 15; i++) m[8][14 - i] = bit(i);
    for (let i = 0; i < 8; i++) m[8][n - 1 - i] = bit(i);
    for (let i = 8; i < 15; i++) m[n - 15 + i][8] = bit(i);
    m[n - 8][8] = true;
  };
  format(base, 0);
  if (v >= 7) {
    const info = bch(v, 0x1f25, 12);
    for (let i = 0; i < 18; i++) { const on = ((info >> i) & 1) === 1, a = n - 11 + (i % 3), b = Math.floor(i / 3); base[a][b] = on; base[b][a] = on; }
  }

  // The bytes, in two-wide columns from the bottom right, zigzagging; then whichever mask scans best.
  const cells = [];
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let k = 0; k < n; k++) {
      const r = ((right + 1) & 2) === 0 ? n - 1 - k : k;
      for (const c of [right, right - 1]) if (base[r][c] === null) cells.push([r, c]);
    }
  }
  let best = null;
  MASKS.forEach((mask, i) => {
    const m = base.map((row) => [...row]);
    cells.forEach(([r, c], k) => { const on = ((all[k >> 3] ?? 0) >> (7 - (k & 7))) & 1; m[r][c] = (on === 1) !== (mask(r, c) === 0); });
    format(m, i);
    const p = penalty(m);
    if (!best || p < best.p) best = { p, m };
  });
  return best.m;
}

/** The code as an SVG string: black on white whatever the theme, with the quiet border scanners need. */
export function qrSvg(text) {
  const m = qrMatrix(text), n = m.length + 8;
  const d = m.map((row, r) => row.map((on, c) => (on ? `M${c + 4} ${r + 4}h1v1h-1z` : '')).join('')).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" role="img" aria-label="QR code"><path fill="#fff" d="M0 0h${n}v${n}H0z"/><path fill="#000" d="${d}"/></svg>`;
}
