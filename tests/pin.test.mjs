import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// O que falharia em silêncio: um guia que sai sem sessão por um endereço
// escrito de outro jeito. O dublê decodifica o caminho, como o servidor da Cloudflare.
const guardado = new Map();
globalThis.caches = { default: {
  match: async (k) => guardado.get(k)?.clone(), put: async (k, r) => { guardado.set(k, r); }, delete: async (k) => guardado.delete(k),
} };
globalThis.fetch = async () => { throw new Error('sem rede'); };
console.error = () => {};
const worker = (await import('../_worker.js')).default;
const env = {
  PIN_HASH: createHash('sha256').update('rg::1234').digest('hex'),
  ASSETS: { fetch: async (r) => new Response(`<html>${decodeURIComponent(new URL(r.url).pathname)}`) },
};
const pede = (caminho, init) => worker.fetch(new Request(`https://rg.exemplo${caminho}`, init), env, { waitUntil() {} });
const entra = (pin, ip) => pede('/api/pin', { method: 'POST', headers: { 'CF-Connecting-IP': ip }, body: JSON.stringify({ pin }) });

test('sem sessão: só a inicial, o script dela e os estilos', async () => {
  for (const p of ['/', '/index.html', '/entrada.js', '/destaque.css', '/fonts/fontes.css']) assert.equal((await pede(p)).status, 200, p);
  for (const p of ['/scan', '/scan.html', '/%73can', '//scan', '/%2Fscan', '/x/..%2Fscan', '/fonts/..%2Fscan', '/README.md', '/_worker.js', '/abas.js', '/tests/pin.test.mjs']) {
    assert.equal((await pede(p)).status, 302, p);
  }
});

test('com o PIN certo os guias abrem', async () => {
  const r = await entra('1234', '192.0.2.1');
  assert.equal(r.status, 204);
  const Cookie = r.headers.get('Set-Cookie').split(';')[0];
  assert.equal((await pede('/scan', { headers: { Cookie } })).status, 200);
  assert.equal((await pede('/scan', { headers: { Cookie: `${Cookie}x` } })).status, 302);
});

test('cinco erros bloqueiam; acertar zera a conta', async () => {
  for (let i = 0; i < 4; i++) assert.equal((await entra('0', '192.0.2.2')).status, 401);
  assert.equal((await entra('1234', '192.0.2.2')).status, 204);
  for (let i = 0; i < 5; i++) assert.equal((await entra('0', '192.0.2.2')).status, 401);
  assert.equal((await entra('1234', '192.0.2.2')).status, 429);
});

test('toda resposta sai com a CSP, igual à do _headers', async () => {
  const { readFileSync } = await import('node:fs');
  const doArquivo = readFileSync(new URL('../_headers', import.meta.url), 'utf8').match(/Content-Security-Policy: (.*)/)[1];
  for (const p of ['/', '/scan', '/api/pin']) assert.equal((await pede(p)).headers.get('Content-Security-Policy'), doArquivo, p);
  assert.match(doArquivo, /script-src 'self';.*connect-src 'self';.*frame-ancestors 'none'/);
});

// A CSP não deixa rodar script escrito no HTML. Um onclick novo não daria erro
// aqui: o botão só pararia de responder em produção.
test('nenhuma página tem script ou evento no HTML, e toda aba acha o painel dela', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const raiz = new URL('../', import.meta.url);
  const paginas = readdirSync(raiz).filter((f) => f.endsWith('.html'));
  assert.ok(paginas.length >= 6);
  for (const f of paginas) {
    const html = readFileSync(new URL(f, raiz), 'utf8');
    for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) assert.match(tag, /^<script data-cfasync="false" src="\/[a-z]+\.js" defer>$/, f);
    assert.doesNotMatch(html, /<[^>]+\son[a-z]+\s*=|javascript:/i, f);
    const paineis = [...html.matchAll(/data-aba="([^"]+)"/g)].map((m) => m[1]);
    for (const id of paineis) assert.ok(html.includes(`id="${id}"`), `${f} #${id}`);
    assert.equal(html.includes('src="/abas.js"'), paineis.length > 0, f);
  }
});
