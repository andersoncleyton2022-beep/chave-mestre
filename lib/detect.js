'use strict';
// "Auto-cadastro": você cola uma URL (e talvez uma chave) e o hub descobre sozinho
// que tipo de coisa é, como autenticar e qual modelo usar — testando de verdade.
const cfg = require('./config');
const { safeFetch, tryJson } = require('./http');
const { applyAuth, normalizeAlias } = require('./items');
const ssrf = require('./ssrf');
const { ApiError } = require('./errors');
const { completarDescricao } = require('./descricao'); // NOVO (20/12/2026): descrição rica (melhoria 6)

// Serviços de IA conhecidos: host -> [apelido sugerido, URL base compatível]
const KNOWN = {
  'api.openai.com': ['openai', 'https://api.openai.com/v1'],
  'api.groq.com': ['groq', 'https://api.groq.com/openai/v1'],
  'openrouter.ai': ['openrouter', 'https://openrouter.ai/api/v1'],
  'api.cerebras.ai': ['cerebras', 'https://api.cerebras.ai/v1'],
  'api.together.xyz': ['together', 'https://api.together.xyz/v1'],
  'api.mistral.ai': ['mistral', 'https://api.mistral.ai/v1'],
  'api.deepseek.com': ['deepseek', 'https://api.deepseek.com/v1'],
  'api.x.ai': ['xai', 'https://api.x.ai/v1'],
  'api.fireworks.ai': ['fireworks', 'https://api.fireworks.ai/inference/v1'],
  'integrate.api.nvidia.com': ['nvidia', 'https://integrate.api.nvidia.com/v1'],
  'api.sambanova.ai': ['sambanova', 'https://api.sambanova.ai/v1'],
};

// Maneiras comuns de enviar uma chave, na ordem em que serão testadas.
const STYLES = [
  { authType: 'bearer' },
  { authType: 'header', authName: 'x-api-key' },
  { authType: 'header', authName: 'api-key' },
  { authType: 'header', authName: 'x-auth-token' },
  { authType: 'header', authName: 'token' },
  { authType: 'query', authName: 'key' },
  { authType: 'query', authName: 'api_key' },
  { authType: 'query', authName: 'apikey' },
  { authType: 'query', authName: 'appid' },
  { authType: 'query', authName: 'access_key' },
  { authType: 'query', authName: 'token' },
  { authType: 'query', authName: 'access_token' },
];
const KEY_PARAMS = /^(api[_-]?key|key|token|access[_-]?token|appid|access[_-]?key)$/i;
const describe = (s) => (s.authType === 'bearer' ? 'Authorization: Bearer' : s.authType === 'header' ? `header ${s.authName}` : `?${s.authName}=`);

async function probe(url, item, deadline) {
  if (Date.now() > deadline) return { status: 0, erro: 'tempo total da análise esgotado' };
  let target;
  try { target = applyAuth(item, url, { Accept: 'application/json, */*;q=0.5' }); } catch { return { status: 0, erro: 'URL inválida' }; }
  try {
    const r = await safeFetch(target.url, { headers: target.headers, timeoutMs: cfg.DETECT_TIMEOUT_MS, maxBytes: 300000 });
    const text = r.buf.toString('utf8');
    return { status: r.status, ms: r.ms, contentType: r.contentType, text, json: tryJson(r.contentType, text) };
  } catch (e) { return { status: 0, erro: e.message }; }
}

// Resposta 2xx que não parece um erro disfarçado (alguns serviços devolvem 200 com {"error":...}).
function looksOk(r) {
  if (!r || r.status < 200 || r.status >= 300) return false;
  const j = r.json;
  if (j && typeof j === 'object' && !Array.isArray(j)) {
    if (j.error || (Array.isArray(j.errors) && j.errors.length) || j.success === false) return false;
    if (typeof j.status === 'string' && /^(error|fail)/i.test(j.status)) return false;
    if (j.cod !== undefined && Number(j.cod) >= 400) return false;
  }
  return true;
}

function pickModel(ids, wantImage) {
  const bad = /embed|whisper|tts|audio|moderation|guard|rerank|transcrib|speech|ocr/i;
  const img = /dall|image|flux|sdxl|stable-diffusion|imagen/i;
  let pool = ids.filter((i) => !bad.test(i));
  pool = wantImage ? pool.filter((i) => img.test(i)) : pool.filter((i) => !img.test(i));
  const pref = [/:free$/i, /llama-3\.3-70b/i, /gpt-4o-mini|gpt-4\.1-mini|gpt-5-mini/i, /flash/i, /haiku/i, /mini|small|instant|lite/i, /instruct|chat|versatile|turbo/i];
  for (const p of pref) { const f = pool.find((i) => p.test(i)); if (f) return f; }
  return pool[0] || null;
}

function openAiBases(u) {
  const p = u.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|completions|models|images\/generations|embeddings|responses)$/, '');
  if (p) return [u.origin + p];
  return [u.origin + '/v1', u.origin];
}

function suggestAlias(host) {
  if (/^[\d.]+$/.test(host) || host.includes(':')) return 'api-' + host.replace(/[.:]/g, '-');
  if (KNOWN[host]) return KNOWN[host][0];
  if (host === 'generativelanguage.googleapis.com') return 'gemini';
  if (host === 'api.anthropic.com') return 'anthropic';
  const h = host.replace(/^(www|api|apis|openapi|v1|v2)\./, '').split('.');
  return normalizeAlias(h[0] === 'api' ? h[1] : h[0]) || 'item';
}

// ---------- sondas específicas ----------
async function tryGemini(key, log, deadline) {
  const base = 'https://generativelanguage.googleapis.com/v1beta';
  const item = { authType: 'header', authName: 'x-goog-api-key', apiKey: key };
  const r = await probe(base + '/models?pageSize=200', item, deadline);
  log(`Gemini: GET /models → ${r.status || r.erro}`);
  if (r.status === 200 && r.json && Array.isArray(r.json.models)) {
    const ids = r.json.models.filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name).replace(/^models\//, ''));
    return { ok: true, sugestao: { type: 'ia_texto', format: 'gemini', baseUrl: base, authType: 'header', authName: 'x-goog-api-key', model: pickModel(ids, false) || '' }, modelos: ids.slice(0, 30), teste: { status: r.status, ms: r.ms } };
  }
  const recusada = r.status === 400 || r.status === 401 || r.status === 403;
  return { ok: false, motivo: recusada ? 'A chave foi recusada pelo Gemini.' : 'Não consegui listar os modelos do Gemini.', sugestao: { type: 'ia_texto', format: 'gemini', baseUrl: base, authType: 'header', authName: 'x-goog-api-key' }, teste: { status: r.status, ms: r.ms } };
}

async function tryAnthropic(key, log, deadline) {
  const base = 'https://api.anthropic.com/v1';
  const item = { authType: 'header', authName: 'x-api-key', apiKey: key, format: 'anthropic' };
  const r = await probe(base + '/models', item, deadline);
  log(`Anthropic: GET /models → ${r.status || r.erro}`);
  const sug = { type: 'ia_texto', format: 'anthropic', baseUrl: base, authType: 'header', authName: 'x-api-key' };
  if (r.status === 200 && r.json && Array.isArray(r.json.data)) {
    const ids = r.json.data.map((m) => m.id);
    return { ok: true, sugestao: { ...sug, model: pickModel(ids, false) || ids[0] || '' }, modelos: ids.slice(0, 30), teste: { status: r.status, ms: r.ms } };
  }
  return { ok: false, motivo: r.status === 401 ? 'A chave foi recusada pela Anthropic.' : 'Não consegui listar os modelos.', sugestao: sug, teste: { status: r.status, ms: r.ms } };
}

async function tryOpenAi(bases, key, wantImage, log, deadline) {
  for (const base of bases) {
    const item = { authType: key ? 'bearer' : 'none', apiKey: key };
    const r = await probe(base + '/models', item, deadline);
    log(`Teste estilo OpenAI: GET ${base}/models → ${r.status || r.erro}`);
    const sug = { type: wantImage ? 'ia_imagem' : 'ia_texto', format: 'openai', baseUrl: base, authType: key ? 'bearer' : 'none' };
    if (r.status === 200 && r.json && Array.isArray(r.json.data) && r.json.data[0] && r.json.data[0].id) {
      const ids = r.json.data.map((m) => String(m.id));
      return { ok: true, sugestao: { ...sug, model: pickModel(ids, wantImage) || '' }, modelos: ids.slice(0, 30), teste: { status: r.status, ms: r.ms } };
    }
    if (r.status === 401 || r.status === 403) return { ok: false, motivo: 'Parece uma API estilo OpenAI, mas a chave foi recusada.', sugestao: sug, teste: { status: r.status, ms: r.ms } };
  }
  return null;
}

async function tryGeneric(urlStr, key, forced, log, deadline) {
  const none = await probe(urlStr, { authType: 'none' }, deadline);
  log(`Sem chave: ${none.status || none.erro}`);
  const amostra = (r) => (r.text || '').slice(0, 300);
  if (looksOk(none)) {
    log('A URL responde sem precisar de chave → tratada como URL pública.');
    return { ok: true, sugestao: { type: 'url_publica', format: 'raw', baseUrl: urlStr, authType: 'none', authName: '' }, teste: { status: none.status, ms: none.ms }, amostra: amostra(none), nota: key ? 'Funciona sem chave; a chave foi guardada mas não é usada.' : undefined };
  }
  if (none.status === 0) return { ok: false, motivo: none.erro || 'Sem resposta da URL.' };
  if (none.status === 404 || none.status === 410) return { ok: false, motivo: `A URL respondeu ${none.status} (não encontrada). Confira o endereço.` };
  if (none.status === 405) {
    return { ok: false, motivo: 'Essa URL só aceita POST, então não consigo testar sozinho. Cadastre manualmente (sugestão salva como "Bearer").', sugestao: { type: 'api', format: 'raw', baseUrl: urlStr, authType: key ? 'bearer' : 'none', authName: '' } };
  }
  if (!key) return { ok: false, motivo: `A URL respondeu ${none.status}: provavelmente precisa de chave. Informe a chave e analise de novo.`, sugestao: { type: 'api', format: 'raw', baseUrl: urlStr, authType: 'bearer', authName: '' } };

  const styles = forced ? [forced, ...STYLES.filter((s) => !(s.authType === forced.authType && s.authName === forced.authName))] : STYLES;
  for (const s of styles) {
    const r = await probe(urlStr, { ...s, apiKey: key }, deadline);
    log(`Chave como ${describe(s)} → ${r.status || r.erro}`);
    if (looksOk(r)) {
      return { ok: true, sugestao: { type: 'api', format: 'raw', baseUrl: urlStr, authType: s.authType, authName: s.authName || '' }, teste: { status: r.status, ms: r.ms }, amostra: amostra(r) };
    }
    if (Date.now() > deadline) break;
  }
  return { ok: false, motivo: 'Nenhum jeito comum de enviar a chave funcionou. Confira a chave/URL ou cadastre manualmente.', sugestao: { type: 'api', format: 'raw', baseUrl: urlStr, authType: 'bearer', authName: '' } };
}

// ---------- função principal ----------
async function detect({ url, apiKey, hint, alias, group, description }) {
  const passos = [];
  const log = (m) => passos.push(m);
  const deadline = Date.now() + cfg.DETECT_BUDGET_MS;
  let raw = String(url || '').trim();
  if (!raw) throw new ApiError(400, 'Informe a URL.', 'url_obrigatoria');
  if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
  let key = String(apiKey || '').trim();
  const h = ['ia_texto', 'ia_imagem', 'api', 'url_publica'].includes(hint) ? hint : 'auto';

  let u;
  try { u = new URL(raw); } catch { throw new ApiError(400, 'URL inválida.', 'url_invalida'); }
  await ssrf.assertSafeUrl(raw);
  const host = u.hostname.toLowerCase();
  const finish = (res, finalUrl) => {
    const sug = { ...(res.sugestao || {}) };
    if (res.sugestao) {
      sug.alias = alias ? normalizeAlias(alias) : suggestAlias(host);
      if (h === 'ia_imagem' && sug.format !== 'gemini') sug.type = 'ia_imagem';
      if (h === 'api' && sug.type === 'url_publica') sug.type = 'api';
      sug.group = group ? normalizeAlias(group) : '';
      sug.description = description || `Auto-detectado (${host})`;
      if (finalUrl) sug.baseUrl = finalUrl;
      // NOVO (20/12/2026, melhoria 6): cadastro automático já nasce com
      // categoria, palavras-chave e exemplo de caminho (só campo vazio).
      Object.assign(sug, completarDescricao(sug));
    }
    return { ok: !!res.ok, verificado: !!res.ok, motivo: res.motivo, nota: res.nota, tipo: sug.type, sugestao: res.sugestao ? sug : undefined, modelos: res.modelos, teste: res.teste, amostra: res.amostra, passos, _key: key };
  };

  // Modelo de URL de imagem com {prompt} (ex.: serviços gratuitos de imagem por GET)
  if (raw.includes('{prompt}')) {
    const test = raw.replace(/\{prompt\}/g, 'teste').replace(/\{size\}/g, '256x256').replace(/\{w\}|\{h\}/g, '256').replace(/\{model\}/g, '');
    const r = await probe(test, { authType: key ? 'bearer' : 'none', apiKey: key }, deadline);
    log(`URL de imagem com {prompt} → ${r.status || r.erro}`);
    const ok = r.status >= 200 && r.status < 300;
    return finish({ ok, motivo: ok ? undefined : 'A URL com {prompt} não respondeu bem.', sugestao: { type: 'ia_imagem', format: 'raw', baseUrl: raw, authType: key ? 'bearer' : 'none', authName: '' }, teste: { status: r.status, ms: r.ms } });
  }

  // Chave colada dentro da URL? Tira de lá e guarda no campo certo.
  let forced = null;
  for (const [k, v] of [...u.searchParams]) {
    if (KEY_PARAMS.test(k) && v) {
      if (!key) { key = v; forced = { authType: 'query', authName: k }; log(`Achei uma chave dentro da URL (parâmetro "${k}"); movi para o campo de chave.`); }
      u.searchParams.delete(k);
    }
  }
  const urlStr = u.toString().replace(/\?$/, '');

  if (h === 'auto' || h === 'ia_texto' || h === 'ia_imagem') {
    if (host === 'generativelanguage.googleapis.com') return finish(await tryGemini(key, log, deadline));
    if (host === 'api.anthropic.com') return finish(await tryAnthropic(key, log, deadline));

    const known = KNOWN[host];
    const path = u.pathname.replace(/\/+$/, '');
    const aiish = known || h !== 'auto' || !path || /\/(v\d+|openai\/v1|api\/v1|inference\/v1|chat\/completions|completions|models|images\/generations)$/.test(path);
    if (aiish) {
      const bases = known && !path ? [known[1]] : openAiBases(u);
      const r = await tryOpenAi(bases, key, h === 'ia_imagem', log, deadline);
      if (r) return finish(r);
    }
  }
  return finish(await tryGeneric(urlStr, key, forced, log, deadline));
}

// ---------- teste de conexão de um item já cadastrado ----------
async function testItem(item) {
  const base = item.baseUrl.replace(/\/+$/, '');
  let url = base;
  if (item.format === 'openai' || item.format === 'anthropic') url = base.replace(/\/(chat\/completions|images\/generations|messages)$/, '') + '/models';
  else if (item.format === 'gemini') url = base + '/models?pageSize=1';
  else if (base.includes('{prompt}')) url = base.replace(/\{prompt\}/g, 'teste').replace(/\{size\}/g, '256x256').replace(/\{w\}|\{h\}/g, '256').replace(/\{model\}/g, '');
  const t = applyAuth(item, url, { Accept: 'application/json, */*;q=0.5' });
  try {
    const r = await safeFetch(t.url, { headers: t.headers, timeoutMs: cfg.DETECT_TIMEOUT_MS, maxBytes: 100000 });
    // IA: a rota de modelos precisa responder 2xx (401 = chave morta).
    // API/URL comum: a raiz pode dar 404/403 e mesmo assim a API estar viva nas sub-rotas;
    // só conta como fora do ar erro de servidor (5xx), chave recusada (401) ou limite (429).
    const ia = item.format === 'openai' || item.format === 'anthropic' || item.format === 'gemini';
    const ok = ia ? (r.status >= 200 && r.status < 300)
      : (r.status < 500 && r.status !== 401 && r.status !== 429);
    return { ok, status: r.status, ms: r.ms, detalhe: ok ? 'Respondeu normalmente.' : r.buf.toString('utf8').slice(0, 160) };
  } catch (e) { return { ok: false, status: 0, ms: 0, detalhe: e.message }; }
}

module.exports = { detect, testItem, looksOk, pickModel };
