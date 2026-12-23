// SPDX-License-Identifier: AGPL-3.0-only
// Setting up the Heating screen on a phone: the link, and the code that carries it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { qrMatrix, qrSvg } from '../../js/qr.js';
import { phoneLink, readRelayLink } from '../../js/radiators.js';

test('the link carries the relay and key after the #, and reads back', () => {
  const link = phoneLink('https://me.github.io/Home-Dashboard-/?x=1', { relay: 'https://radiators-relay.me.workers.dev/', key: 'abc DEF+1' });
  assert.equal(link, 'https://me.github.io/Home-Dashboard-/heating/#relay=radiators-relay.me.workers.dev&key=abc%20DEF%2B1');
  assert.equal(new URL(link).search, '', 'nothing a server would see');
  assert.deepEqual(readRelayLink(link), { relay: 'https://radiators-relay.me.workers.dev', key: 'abc DEF+1' });
});

test('the relay\'s own links work too; anything else, or anywhere but workers.dev, does not', () => {
  const relay = 'https://radiators-relay.me.workers.dev';
  assert.deepEqual(readRelayLink(` ${relay}/setup?key=k1 `), { relay, key: 'k1' });
  assert.deepEqual(readRelayLink(`${relay}/mcp/k1`), { relay, key: 'k1' });
  for (const x of ['', 'radiators-relay', relay, 'https://evil.example/setup?key=k', 'https://me.github.io/heating/#relay=evil.example&key=k', 'https://me.github.io/heating/#relay=a.workers.dev.evil.example&key=k', 'http://a.workers.dev/setup?key=k', 'https://me.github.io/heating/']) {
    assert.equal(readRelayLink(x), null, x);
  }
});

test('the code: these patterns were read back by a separate decoder (ZXing) when it was written', () => {
  const text = (n) => ('https://a.bc/#k=' + 'aB3xYz9Qw7'.repeat(50)).slice(0, n);
  const print = (n) => { const m = qrMatrix(text(n)); return [m.length, createHash('sha256').update(m.map((r) => r.map(Number).join('')).join('')).digest('hex').slice(0, 16)]; };
  assert.deepEqual([20, 150, 213, 412].map(print), [[25, '45804b7cd3801193'], [49, 'b2bcc8fc1f8765cf'], [57, '2874e896294a026f'], [77, 'a3f1cedb5d519e85']]);
  assert.throws(() => qrMatrix(text(413)), /Too long/);
  assert.match(qrSvg('hello'), /^<svg [^>]*viewBox="0 0 29 29"/); // 21 and the border on each side
});

test('the app\'s own page may only contact the relay, and its manifest stays inside heating/', () => {
  const at = (f) => readFileSync(new URL(`../../heating/${f}`, import.meta.url), 'utf8');
  assert.equal(at('index.html').match(/connect-src ([^;]+);/)[1], "'self' https://*.workers.dev");
  const m = JSON.parse(at('manifest.webmanifest'));
  assert.deepEqual([m.start_url, m.scope, m.display], ['./', './', 'standalone']);
  for (const i of m.icons) assert.ok(at(i.src).length > 100, i.src);
});
