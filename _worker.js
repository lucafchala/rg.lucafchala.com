/**
 * _worker.js — Cloudflare Pages Worker do rg.lucafchala.com
 *
 * O PIN é conferido AQUI, no servidor. A página nunca recebe o PIN nem o hash.
 *
 *   POST /api/pin   {pin}  → 204 + cookie de sessão | 401 errado | 429 muitas tentativas
 *   POST /api/sair         → 204 e apaga o cookie
 *   Tudo fora a página inicial, o script dela e os estilos, sem sessão válida → 302 para /
 *
 * Variáveis (painel do Cloudflare Pages):
 *   PIN_HASH        — SHA-256 hex de "rg::" + PIN (obrigatória; sem ela, tudo fechado)
 *   SESSAO_SEGREDO  — opcional: chave do HMAC do cookie. Sem ela a chave sai do
 *                     PIN_HASH. Atenção: até 12/2026 o PIN_HASH ia dentro da
 *                     página; quem guardou aquele valor pode forjar cookie até o
 *                     PIN ser trocado (o que troca o PIN_HASH) ou SESSAO_SEGREDO
 *                     ser definido.
 */

const COOKIE = 'rg_sessao';
const SESSAO_S = 12 * 3600;
const TENTATIVAS = 5;          // erros permitidos…
const JANELA_S = 15 * 60;      // …nesta janela, por IP (/64 em IPv6)
const PUBLICAS = new Set(['/', '/index.html']);

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Comparação em tempo constante (o tamanho não é segredo aqui). */
function iguais(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function sha256hex(s) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

async function chaveSessao(env) {
  const base = env.SESSAO_SEGREDO || `rg-sessao::${env.PIN_HASH}`;
  return crypto.subtle.importKey('raw', new TextEncoder().encode(base), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

async function assina(env, exp) {
  return b64url(await crypto.subtle.sign('HMAC', await chaveSessao(env), new TextEncoder().encode(`rg:${exp}`)));
}

function lerCookie(request, nome) {
  const c = request.headers.get('Cookie') || '';
  for (const parte of c.split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === nome) return v.join('=');
  }
  return '';
}

async function sessaoValida(request, env) {
  if (!env.PIN_HASH) return false;
  const [exp, sig] = lerCookie(request, COOKIE).split('.');
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < Date.now() / 1000) return false;
  return iguais(sig, await assina(env, exp));
}

/** IPv6 conta pelo /64 inteiro: trocar o fim do endereço não dá tentativas novas. */
function ipParaLimite(ip) {
  if (!ip || !ip.includes(':')) return ip || 'sem-ip';
  const [esq, dir = ''] = ip.split('::');
  const a = esq ? esq.split(':') : [];
  const b = dir ? dir.split(':') : [];
  const g = [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return g.slice(0, 4).map((x) => (parseInt(x, 16) || 0).toString(16)).join(':') + '::/64';
}

// Contador no Cache API: por data center, sem KV. Basta para segurar quem tenta
// adivinhar um PIN curto; não é um limite global.
const urlLimite = (ip) => `https://rg-limite.invalid/${encodeURIComponent(ipParaLimite(ip))}`;
async function erros(ip) {
  const r = await caches.default.match(urlLimite(ip));
  return r ? Number(await r.text()) || 0 : 0;
}
async function anotaErro(ip, n) {
  await caches.default.put(urlLimite(ip), new Response(String(n), { headers: { 'Cache-Control': `max-age=${JANELA_S}` } }));
}

const semCache = { 'Cache-Control': 'no-store' };
const json = (status, corpo, extra = {}) => new Response(corpo === null ? null : JSON.stringify(corpo), {
  status, headers: { ...semCache, ...(corpo === null ? {} : { 'Content-Type': 'application/json' }), ...extra },
});

async function entrar(request, env) {
  if (!env.PIN_HASH) return json(503, { erro: 'PIN não configurado' });
  const origem = request.headers.get('Origin');
  if (origem && origem !== new URL(request.url).origin) return json(403, { erro: 'origem' });
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const n = await erros(ip);
  if (n >= TENTATIVAS) return json(429, { erro: 'muitas tentativas' }, { 'Retry-After': String(JANELA_S) });
  let pin = '';
  try { pin = String((await request.json()).pin || '').trim().slice(0, 32); } catch { /* corpo inválido = PIN vazio */ }
  // Conta ANTES de conferir (e apaga se acertar): pedidos simultâneos leriam
  // todos o mesmo contador. O Cache API não é atômico, então isto encolhe a
  // brecha, não fecha.
  await anotaErro(ip, n + 1);
  if (!pin || !iguais(await sha256hex(`rg::${pin}`), String(env.PIN_HASH).toLowerCase())) {
    return json(401, { erro: 'PIN incorreto', restam: Math.max(0, TENTATIVAS - n - 1) });
  }
  await caches.default.delete(urlLimite(ip));
  const exp = Math.floor(Date.now() / 1000) + SESSAO_S;
  return json(204, null, { 'Set-Cookie': `${COOKIE}=${exp}.${await assina(env, exp)}; Path=/; Max-Age=${SESSAO_S}; HttpOnly; Secure; SameSite=Strict` });
}

// Fechado por padrão: só isto sai sem sessão. A lista do que PROTEGER não
// serve, porque o servidor de arquivos decodifica o caminho antes de procurar e
// o mesmo guia responde por vários endereços.
const livre = (p) => PUBLICAS.has(p) || p === '/entrada.js' || p === '/destaque.css' || /^\/fonts\/[\w.-]+$/.test(p);

// Cabeçalhos de segurança em TODA resposta. No modo avançado (_worker.js) o
// Pages não garante o _headers nas respostas que passam pelo Worker, então
// eles saem daqui.
const SEGURANCA = {
  // Só roda script de arquivo deste endereço: nem um <script> posto no meio do
  // HTML, nem um onclick (o script contra robôs da Cloudflare cai aqui também).
  // E nada manda dados para fora: connect-src, img-src e form-action idem.
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(), camera=(), microphone=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  // Área pessoal: fora dos buscadores.
  'X-Robots-Tag': 'noindex, nofollow',
};

function comSeguranca(res) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(SEGURANCA)) r.headers.set(k, v);
  return r;
}

export default {
  async fetch(request, env, ctx) {
    return comSeguranca(await responder(request, env, ctx));
  },
};

async function responder(request, env, ctx) {
  const url = new URL(request.url);
  const p = url.pathname;

  if (p === '/api/pin') return request.method === 'POST' ? entrar(request, env) : json(405, { erro: 'use POST' }, { Allow: 'POST' });
  if (p === '/api/sair') {
    return request.method === 'POST'
      ? json(204, null, { 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` })
      : json(405, { erro: 'use POST' }, { Allow: 'POST' });
  }

  if (!livre(p)) {
    if (!(await sessaoValida(request, env))) return new Response(null, { status: 302, headers: { Location: '/', ...semCache } });
    const r = await env.ASSETS.fetch(request);
    const h = new Headers(r.headers);
    h.set('Cache-Control', 'no-store');
    return new Response(r.body, { status: r.status, headers: h });
  }

  if (!PUBLICAS.has(p) || request.method !== 'GET') return env.ASSETS.fetch(request);

  // Sem validação condicional: a resposta é no-store, e um 304 aqui viraria
  // uma página vazia depois do .text().
  const pedido = new Request(request);
  pedido.headers.delete('If-None-Match');
  pedido.headers.delete('If-Modified-Since');
  const response = await env.ASSETS.fetch(pedido);
  if (response.status !== 200) return response;

  let html = await response.text();

  // A página só fica sabendo SE há sessão (para abrir o menu direto), nunca o PIN.
  if (await sessaoValida(request, env)) html = html.replace('<html', '<html data-sessao="1"');

  // Aviso de lançamento de álbum do fotos (ver o bloco no fim do arquivo).
  // Falhou? A página sai sem ele.
  try {
    html = injeta(html, await lerDestaque((p2) => ctx.waitUntil(p2)));
  } catch (e) {
    console.error('destaque: faixa não posta', e);
  }

  // Headers, não objeto: com o spread, "content-type" (do asset) e
  // "Content-Type" eram duas chaves e o valor saía repetido. E o corpo
  // mudou: Content-Length e ETag do asset original não valem mais.
  const headers = new Headers(response.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.delete('Content-Length');
  headers.delete('ETag');
  return new Response(html, { status: response.status, headers });
}

// ─────────────────────────────────────────────────────────────────────────
// Aviso de lançamento de álbum do fotos, posto no HTML pelo servidor: nenhum
// script na página (que guarda dados de documento) e nenhuma origem nova. É a
// MESMA lógica de functions/_lib/destaque-servidor.js em keys, pays e proof,
// colada aqui porque o _worker.js é um arquivo só — mudou lá, mude aqui. Só
// na página inicial (a do PIN): impressão e guias ficam de fora. Explicação
// completa no docs/ALBUM.md do fotos ("Aviso nos outros sites").
// ─────────────────────────────────────────────────────────────────────────

const DESTAQUE_FONTE = 'https://fotos.lucafchala.com/api/destaque';
// Domínio novo de álbum no fotos (DOMINIOS_DE_ALBUM) precisa entrar aqui.
const HOSTS_DE_ALBUM = new Set(['fotos.lucafchala.com', 'entrenos2026.com']);
const CACHE_S = 300;
const CACHE_FALHA_S = 60;
const INATIVO = Object.freeze({ ativo: false });

const texto = (v, max) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Só o que a faixa desenha, conferido. */
function limpaDestaque(d) {
  if (!d || typeof d !== 'object' || d.ativo !== true) return INATIVO;
  const titulo = texto(d.titulo, 80);
  const linha = texto(d.linha, 80);
  let url;
  try { url = new URL(String(d.url)); } catch { return INATIVO; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !HOSTS_DE_ALBUM.has(url.hostname)) return INATIVO;
  if (!titulo) return INATIVO;
  return { ativo: true, titulo, linha, url: url.href };
}

function faixaHTML(d) {
  // O <aside> envolve também o checkbox: solto, ele fica fora de qualquer região
  // para quem usa leitor de tela.
  return '<aside aria-label="Aviso"><input type="checkbox" id="lfc-dq-x" class="lfc-dq-chk" aria-label="Fechar aviso">'
    + '<div class="lfc-dq">'
    + `<a class="lfc-dq-a" href="${esc(d.url)}"><span class="lfc-dq-k">${esc(d.linha || 'Novo álbum')}</span>`
    + `<span><b>${esc(d.titulo)}</b><span class="lfc-dq-r"> · o álbum está no ar</span></span><span class="lfc-dq-c">Ver o álbum →</span></a>`
    + '<label class="lfc-dq-x" for="lfc-dq-x" aria-hidden="true">×</label></div></aside>';
}

/** A página com a faixa (ou a mesma, se não houver onde pôr). */
function injeta(html, d) {
  if (!d || !d.ativo || html.includes('class="lfc-dq"')) return html;
  const b = html.match(/<body\b[^>]*>/i);
  const h = html.search(/<\/head>/i);
  if (!b || h < 0 || h > b.index) return html;
  // Depois do link "pular para o conteúdo", se a página tiver um: ele precisa
  // continuar sendo o primeiro Tab.
  const pular = html.slice(b.index + b[0].length).match(/^\s*<a class="skip"[^>]*>[^<]*<\/a>/);
  const fim = b.index + b[0].length + (pular ? pular[0].length : 0);
  return html.slice(0, h) + '<link rel="stylesheet" href="/destaque.css">\n' + html.slice(h, fim) + faixaHTML(d) + html.slice(fim);
}

/** O destaque do fotos, com cache de 5 min na borda (1 min quando falha). */
async function lerDestaque(waitUntil = () => {}) {
  const cache = globalThis.caches && caches.default;
  const chave = 'https://destaque.invalid/v1';
  if (cache) {
    try { const hit = await cache.match(chave); if (hit) return limpaDestaque(await hit.json()); } catch { /* segue sem cache */ }
  }
  let d = INATIVO;
  let ok = false;
  try {
    const r = await fetch(DESTAQUE_FONTE, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2000) });
    if (r.ok) { d = limpaDestaque(await r.json()); ok = true; }
  } catch (e) {
    console.error('destaque: fotos não respondeu', e);
  }
  if (cache) {
    const s = ok ? CACHE_S : CACHE_FALHA_S;
    waitUntil(cache.put(chave, new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${s}` } })).catch(() => {}));
  }
  return d;
}
