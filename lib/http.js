'use strict';
// Chamadas externas seguras: SSRF, timeout, limite de tamanho e redirecionamentos controlados.
const cfg = require('./config');
const ssrf = require('./ssrf');
const { ApiError } = require('./errors');

async function readLimited(res, max) {
  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  if (!reader) {
    const b = Buffer.from(await res.arrayBuffer());
    return { buf: b.subarray(0, max), truncated: b.length > max };
  }
  const chunks = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      chunks.push(value.subarray(0, value.length - (total - max)));
      truncated = true;
      try { await reader.cancel(); } catch { /* ignora */ }
      break;
    }
    chunks.push(value);
  }
  return { buf: Buffer.concat(chunks), truncated };
}

async function safeFetch(url, opts = {}) {
  const { method = 'GET', headers = {}, body, timeoutMs = cfg.TIMEOUT_MS, maxBytes = cfg.MAX_RESPONSE_BYTES } = opts;
  let current = url;
  let m = method;
  let b = body;
  let h = { ...headers };
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    for (let i = 0; i <= 3; i++) {
      const u = await ssrf.assertSafeUrl(current);
      let res;
      try {
        res = await fetch(u.toString(), { method: m, headers: h, body: b, redirect: 'manual', signal: ctrl.signal });
      } catch (err) {
        if (err.name === 'AbortError') throw new ApiError(504, `Tempo esgotado (${Math.round(timeoutMs / 1000)}s) ao chamar o serviço externo.`, 'timeout');
        throw new ApiError(502, 'Falha de rede ao chamar o serviço externo: ' + ((err.cause && err.cause.code) || err.message), 'rede');
      }
      const loc = res.headers.get('location');
      if ([301, 302, 303, 307, 308].includes(res.status) && loc) {
        const next = new URL(loc, u);
        if (next.host !== u.host) {
          // mudou de site: não leva cabeçalhos de autenticação junto
          const keep = {};
          for (const k of Object.keys(h)) if (/^(content-type|accept)$/i.test(k)) keep[k] = h[k];
          h = keep;
        }
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && m === 'POST')) { m = 'GET'; b = undefined; }
        current = next.toString();
        try { await res.body.cancel(); } catch { /* ignora */ }
        continue;
      }
      const { buf, truncated } = await readLimited(res, maxBytes);
      return { status: res.status, ok: res.ok, contentType: res.headers.get('content-type') || '', buf, truncated, ms: Date.now() - started };
    }
    throw new ApiError(502, 'Redirecionamentos demais.', 'redirecionamento');
  } finally {
    clearTimeout(timer);
  }
}

const isTextual = (ct) => !ct || /(json|text|xml|javascript|html|csv|yaml|urlencoded)/i.test(ct);

function tryJson(ct, text) {
  if (!text) return undefined;
  if (/json/i.test(ct) || /^\s*[[{]/.test(text)) {
    try { return JSON.parse(text); } catch { return undefined; }
  }
  return undefined;
}

module.exports = { safeFetch, isTextual, tryJson };
