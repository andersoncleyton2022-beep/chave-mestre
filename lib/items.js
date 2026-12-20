'use strict';
// Como um item do registro é validado, mostrado (sem segredos) e autenticado.
const { ApiError } = require('./errors');

const TYPES = ['ia_texto', 'ia_imagem', 'api', 'url_publica'];
const FORMATS = ['openai', 'gemini', 'anthropic', 'raw'];
const AUTH_TYPES = ['bearer', 'header', 'query', 'none'];
const SENSITIVE_PARAM = /key|token|secret|auth|sig|pass|appid/i;

const bad = (msg, codigo) => new ApiError(400, msg, codigo || 'item_invalido');
const cleanStr = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function normalizeAlias(s) {
  return String(s || '').toLowerCase().trim().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

// Valida e completa um item. "existing" = versão já salva (para edições parciais).
function sanitizeItem(input, existing, opts = {}) {
  const i = input || {};
  const ex = existing || {};
  const now = new Date().toISOString();

  const alias = normalizeAlias(i.alias || ex.alias);
  if (!alias) throw bad('O apelido (alias) é obrigatório. Use letras, números, - ou _.', 'alias_invalido');

  const type = i.type !== undefined && i.type !== '' ? i.type : (ex.type || 'api');
  if (!TYPES.includes(type)) throw bad(`Tipo inválido. Use: ${TYPES.join(', ')}.`);

  const defFormat = type === 'ia_texto' || type === 'ia_imagem' ? 'openai' : 'raw';
  const format = i.format !== undefined && i.format !== '' ? i.format : (ex.format || defFormat);
  if (!FORMATS.includes(format)) throw bad(`Formato inválido. Use: ${FORMATS.join(', ')}.`);

  const baseUrl = cleanStr(i.baseUrl !== undefined ? i.baseUrl : ex.baseUrl, 2000);
  if (!baseUrl) throw bad('A URL base é obrigatória.', 'url_obrigatoria');
  if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) throw bad('A URL base precisa começar com http:// ou https://.', 'url_invalida');

  let apiKey;
  if (i.apiKey === undefined || i.apiKey === null || i.apiKey === '') apiKey = i.limparChave ? '' : (ex.apiKey || '');
  else apiKey = cleanStr(String(i.apiKey), 4000);

  let authType = i.authType !== undefined && i.authType !== '' ? i.authType : ex.authType;
  if (!authType) {
    if (format === 'gemini' || format === 'anthropic') authType = 'header';
    else if (!apiKey) authType = 'none';
    else authType = i.authName ? 'header' : 'bearer';
  }
  if (!AUTH_TYPES.includes(authType)) throw bad(`Tipo de autenticação inválido. Use: ${AUTH_TYPES.join(', ')}.`);

  let authName = cleanStr(i.authName !== undefined ? i.authName : ex.authName, 100);
  if (!authName) {
    if (authType === 'header') authName = format === 'gemini' ? 'x-goog-api-key' : 'x-api-key';
    else if (authType === 'query') authName = 'key';
  }
  if (authType === 'header' && !/^[A-Za-z0-9_-]+$/.test(authName)) throw bad('Nome de header inválido.');
  if (authType === 'query' && !/^[A-Za-z0-9_.-]+$/.test(authName)) throw bad('Nome de parâmetro inválido.');
  if (authType === 'bearer' || authType === 'none') authName = '';

  return {
    alias,
    type,
    format,
    baseUrl,
    apiKey,
    authType,
    authName,
    model: cleanStr(i.model !== undefined ? i.model : ex.model, 200),
    group: normalizeAlias(i.group !== undefined ? i.group : ex.group),
    description: cleanStr(i.description !== undefined ? i.description : ex.description, 300),
    enabled: i.enabled !== undefined ? i.enabled !== false : ex.enabled !== false,
    // NOVO (20/12/2026): cache por item (melhoria 4). Segundos que a resposta
    // pode ficar guardada; ausente = tempo padrão do lib/cache.js; 0 desliga.
    cacheSegundos: i.cacheSegundos !== undefined && i.cacheSegundos !== null && i.cacheSegundos !== ''
      ? Math.max(0, Math.min(604800, Math.floor(Number(i.cacheSegundos) || 0)))
      : (typeof ex.cacheSegundos === 'number' ? ex.cacheSegundos : undefined),
    // NOVO (20/12/2026): descrição rica (melhoria 6). Campos opcionais pra IA
    // escolher a API certa; item antigo sem eles continua como está, e edição
    // parcial mantém o que já tinha. Ver lib/descricao.js.
    categoria: cleanStr(i.categoria !== undefined ? i.categoria : ex.categoria, 40),
    palavrasChave: (Array.isArray(i.palavrasChave) ? i.palavrasChave
      : (typeof i.palavrasChave === 'string' && i.palavrasChave.trim() ? i.palavrasChave.split(/[,\s]+/)
        : (Array.isArray(ex.palavrasChave) ? ex.palavrasChave : [])))
      .map((p) => cleanStr(String(p), 30)).filter(Boolean).slice(0, 10),
    exemploCaminho: cleanStr(i.exemploCaminho !== undefined ? i.exemploCaminho : ex.exemploCaminho, 200),
    createdAt: i.createdAt || ex.createdAt || now,
    updatedAt: opts.keepDates && i.updatedAt ? i.updatedAt : now,
  };
}

function maskKey(k) {
  if (!k) return null;
  return k.length >= 8 ? '••••' + k.slice(-4) : '••••';
}

// Esconde chaves que o usuário tenha colado dentro da URL.
function publicUrl(u) {
  return String(u || '')
    .replace(/\/\/([^/@\s]+)@/, '//***@')
    .replace(/([?&])([^=&#]+)=([^&#]*)/g, (m, s, k) => (SENSITIVE_PARAM.test(k) ? `${s}${k}=***` : m));
}

function publicItem(it) {
  return {
    alias: it.alias,
    type: it.type,
    format: it.format,
    baseUrl: publicUrl(it.baseUrl),
    authType: it.authType,
    authName: it.authName,
    model: it.model,
    group: it.group,
    description: it.description,
    enabled: it.enabled !== false,
    cacheSegundos: typeof it.cacheSegundos === 'number' ? it.cacheSegundos : undefined,
    categoria: it.categoria || '',
    palavrasChave: Array.isArray(it.palavrasChave) ? it.palavrasChave : [],
    exemploCaminho: it.exemploCaminho || '',
    source: it.source || 'registro',
    keyHint: maskKey(it.apiKey),
    keyError: it.keyError || undefined,
    updatedAt: it.updatedAt,
  };
}

function setHeader(h, name, value) {
  for (const k of Object.keys(h)) if (k.toLowerCase() === name.toLowerCase()) delete h[k];
  h[name] = value;
}

// Coloca a chave real do item no pedido (header ou query). Quem chamou nunca vê isso.
function applyAuth(item, urlStr, headers) {
  const h = { ...(headers || {}) };
  let url = urlStr;
  if (item.format === 'anthropic') setHeader(h, 'anthropic-version', '2023-06-01');
  const key = item.apiKey;
  if (!key || item.authType === 'none') return { url, headers: h };
  if (item.authType === 'bearer') setHeader(h, 'Authorization', 'Bearer ' + key);
  else if (item.authType === 'header') setHeader(h, item.authName || 'x-api-key', key);
  else if (item.authType === 'query') {
    const u = new URL(url);
    u.searchParams.set(item.authName || 'key', key);
    url = u.toString();
  }
  return { url, headers: h };
}

module.exports = { TYPES, FORMATS, AUTH_TYPES, normalizeAlias, sanitizeItem, maskKey, publicUrl, publicItem, applyAuth };
