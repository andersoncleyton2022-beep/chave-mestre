'use strict';
// IA de texto e de imagem: escolhe o item, chama o serviço e tenta o reserva se falhar.
const cfg = require('./config');
const store = require('./store');
const { safeFetch, tryJson } = require('./http');
const { applyAuth } = require('./items');
const { ApiError } = require('./errors');

// ---------- saúde das chaves (pausa curta para chaves que falharam) ----------
const cooldown = new Map(); // alias -> até quando
const counters = new Map(); // rodízio
const markFail = (alias, status) => {
  const ms = status === 429 ? 60000 : status === 401 || status === 403 || status === 402 ? 600000 : 15000;
  cooldown.set(alias, Date.now() + ms);
};
const isCool = (alias) => {
  const t = cooldown.get(alias);
  if (!t) return false;
  if (Date.now() > t) { cooldown.delete(alias); return false; }
  return true;
};
function rotate(arr, key) {
  if (arr.length < 2) return arr;
  const n = counters.get(key) || 0;
  counters.set(key, n + 1);
  const s = n % arr.length;
  return arr.slice(s).concat(arr.slice(0, s));
}

// provider pode ser: apelido de um item, nome de um grupo (rodízio) ou formato (openai/gemini/anthropic)
function pickCandidates(type, provider, defaults) {
  const enabled = store.all().filter((i) => i.enabled !== false && i.type === type);
  const names = provider ? [String(provider).toLowerCase()] : defaults;
  let list = [];
  for (const n of names) {
    const byAlias = enabled.filter((i) => i.alias === n);
    if (byAlias.length) { list.push(...byAlias); continue; }
    const byGroup = enabled.filter((i) => i.group === n);
    if (byGroup.length) { list.push(...rotate(byGroup, 'g:' + n)); continue; }
    const byFormat = enabled.filter((i) => i.format === n);
    if (byFormat.length) { list.push(...rotate(byFormat, 'f:' + n)); continue; }
    if (provider) throw new ApiError(404, `Provedor "${n}" não encontrado entre os itens ativos do tipo ${type}. Veja GET /v1/registry.`, 'provedor_nao_encontrado');
  }
  if (!list.length && !provider) list = rotate(enabled, 'todos:' + type);
  list = [...new Map(list.map((i) => [i.alias, i])).values()];
  list = list.filter((i) => !isCool(i.alias)).concat(list.filter((i) => isCool(i.alias)));
  return list.slice(0, cfg.MAX_ATTEMPTS);
}

function upstreamError(status, json, text) {
  const raw = json && ((json.error && (json.error.message || (typeof json.error === 'string' ? json.error : JSON.stringify(json.error)))) || json.message || json.detail);
  const msg = String(raw || text || '').slice(0, 300) || 'sem detalhes';
  const e = new ApiError(502, `O serviço respondeu ${status}: ${msg}`, 'erro_no_provedor');
  e.upstreamStatus = status;
  return e;
}

async function postJson(item, url, body, extra = {}, timeoutMs) { // NOVO (21/12/2026): relógio próprio por chamada (visão de vídeo)
  const { url: u, headers } = applyAuth(item, url, { 'Content-Type': 'application/json', Accept: 'application/json', ...extra });
  const r = await safeFetch(u, { method: 'POST', headers, body: JSON.stringify(body), ...(timeoutMs ? { timeoutMs } : {}) });
  const text = r.buf.toString('utf8');
  const json = tryJson(r.contentType, text);
  if (!r.ok) throw upstreamError(r.status, json, text);
  if (!json) throw new ApiError(502, 'A resposta do serviço não veio em JSON.', 'resposta_invalida');
  return { json, r };
}

// ---------- multimodal (NOVO 20/12/2026): foto/áudio que a pessoa manda ----------
// O Gemini enxerga foto e ouve áudio. Provado ao vivo na porta OpenAI-compatível
// dele: imagem E áudio (mp3, ogg/opus do WhatsApp, m4a, wav) vão como parte
// "image_url" com data URI. ("input_audio" lá só aceita wav/mp3, por isso não usamos.)
// Só item multimodal recebe mídia: sem isso, foto cairia numa IA que não enxerga.
const ehMultimodal = (item) => item.format === 'gemini'
  || /generativelanguage|gemini/i.test([item.alias, item.baseUrl, item.model].join(' '));
const dataUri = (m) => `data:${m.mime};base64,${m.base64}`;

// ---------- texto ----------
async function callText(item, o, model) {
  const base = item.baseUrl.replace(/\/+$/, '');
  if (!model) throw new ApiError(400, `Nenhum modelo definido para "${item.alias}". Informe "model" no pedido ou cadastre um modelo padrão no item.`, 'sem_modelo');

  if (item.format === 'gemini') {
    const parts = [{ text: o.prompt }];
    for (const m of o.midias || []) { // NOVO (21/12/2026): link do YouTube vai direto pro Gemini
      if (m.tipo === 'youtube') parts.unshift({ fileData: { fileUri: m.url }, videoMetadata: { startOffset: '0s', endOffset: '90s' } });
      else parts.push({ inlineData: { mimeType: m.mime, data: m.base64 } });
    }
    const body = { contents: [{ role: 'user', parts }], generationConfig: {} };
    if (o.system) body.systemInstruction = { parts: [{ text: o.system }] };
    if (o.temperature !== undefined) body.generationConfig.temperature = o.temperature;
    if (o.max_tokens !== undefined) body.generationConfig.maxOutputTokens = o.max_tokens;
    const { json } = await postJson(item, `${base}/models/${encodeURIComponent(model)}:generateContent`, body, {}, o.timeoutMs);
    const cand = json.candidates && json.candidates[0];
    const text = cand && cand.content && cand.content.parts ? cand.content.parts.map((p) => p.text || '').join('') : '';
    if (!text) throw new ApiError(502, 'O Gemini não devolveu texto (pode ter sido bloqueado por filtro).', 'resposta_vazia');
    return text;
  }

  if (item.format === 'anthropic') {
    const body = { model, max_tokens: o.max_tokens || 1024, messages: [{ role: 'user', content: o.prompt }] };
    if (o.system) body.system = o.system;
    if (o.temperature !== undefined) body.temperature = Math.min(1, o.temperature);
    const { json } = await postJson(item, `${base.replace(/\/messages$/, '')}/messages`, body, {}, o.timeoutMs);
    const text = Array.isArray(json.content) ? json.content.map((c) => c.text || '').join('') : '';
    if (!text) throw new ApiError(502, 'A resposta não trouxe texto.', 'resposta_vazia');
    return text;
  }

  // openai (e compatíveis: Groq, OpenRouter, Cerebras, Together...)
  const messages = [];
  if (o.system) messages.push({ role: 'system', content: o.system });
  if (o.midias && o.midias.length) {
    // foto e áudio anexados vão junto da pergunta, na mesma mensagem
    const partes = [{ type: 'text', text: o.prompt }];
    for (const m of o.midias) partes.push({ type: 'image_url', image_url: { url: dataUri(m) } });
    messages.push({ role: 'user', content: partes });
  } else messages.push({ role: 'user', content: o.prompt });
  const body = { model, messages };
  if (o.temperature !== undefined) body.temperature = o.temperature;
  if (o.max_tokens !== undefined) body.max_tokens = o.max_tokens;
  const { json } = await postJson(item, `${base.replace(/\/chat\/completions$/, '')}/chat/completions`, body, {}, o.timeoutMs);
  const msg = json.choices && json.choices[0] && json.choices[0].message;
  const text = msg && typeof msg.content === 'string' ? msg.content : '';
  if (!text) throw new ApiError(502, 'A resposta não trouxe texto.', 'resposta_vazia');
  return text;
}

// ---------- imagem ----------
function findImage(node, depth = 0) {
  if (depth > 5 || node == null) return null;
  if (typeof node === 'string') {
    if (/^data:image\//.test(node)) return { base64: node.split(',')[1], mime: node.slice(5, node.indexOf(';')) };
    if (/^https?:\/\//.test(node)) return { url: node };
    if (node.length > 400 && /^[A-Za-z0-9+/=\s]+$/.test(node)) return { base64: node.replace(/\s/g, ''), mime: 'image/png' };
    return null;
  }
  if (Array.isArray(node)) { for (const n of node) { const f = findImage(n, depth + 1); if (f) return f; } return null; }
  if (typeof node === 'object') {
    for (const k of ['url', 'image_url', 'image', 'b64_json', 'base64', 'output', 'data', 'images', 'result']) {
      if (k in node) { const f = findImage(node[k], depth + 1); if (f) return f; }
    }
    for (const v of Object.values(node)) { const f = findImage(v, depth + 1); if (f) return f; }
  }
  return null;
}

async function callImage(item, o, model) {
  const size = o.size || '1024x1024';
  const [w, h] = size.split('x').map((n) => parseInt(n, 10) || 1024);

  if (item.format === 'openai') {
    const base = item.baseUrl.replace(/\/+$/, '').replace(/\/images\/generations$/, '');
    const body = { prompt: o.prompt, size, n: 1 };
    if (model) body.model = model;
    const { json } = await postJson(item, `${base}/images/generations`, body);
    const d = json.data && json.data[0];
    if (d && d.url) return { url: d.url };
    if (d && d.b64_json) return { base64: d.b64_json, mime: 'image/png' };
    throw new ApiError(502, 'A resposta não trouxe imagem.', 'resposta_vazia');
  }

  // formato "raw": URL com {prompt} (GET) ou POST genérico
  if (item.baseUrl.includes('{prompt}')) {
    const url = item.baseUrl
      .replace(/\{prompt\}/g, encodeURIComponent(o.prompt))
      .replace(/\{size\}/g, size).replace(/\{w\}/g, w).replace(/\{h\}/g, h)
      .replace(/\{model\}/g, encodeURIComponent(model || ''));
    if (item.authType === 'none' || !item.apiKey) return { url };
    const a = applyAuth(item, url, { Accept: 'image/*,application/json' });
    const r = await safeFetch(a.url, { headers: a.headers });
    if (!r.ok) throw upstreamError(r.status, null, r.buf.toString('utf8'));
    if (/^image\//i.test(r.contentType)) return { base64: r.buf.toString('base64'), mime: r.contentType.split(';')[0] };
    const f = findImage(tryJson(r.contentType, r.buf.toString('utf8')));
    if (f) return f;
    throw new ApiError(502, 'Não encontrei a imagem na resposta.', 'resposta_vazia');
  }
  const { json, r } = await postJsonLoose(item, item.baseUrl, { prompt: o.prompt, size, ...(model ? { model } : {}) });
  if (r && /^image\//i.test(r.contentType)) return { base64: r.buf.toString('base64'), mime: r.contentType.split(';')[0] };
  const f = findImage(json);
  if (f) return f;
  throw new ApiError(502, 'Não encontrei a imagem na resposta. Trecho: ' + JSON.stringify(json).slice(0, 300), 'resposta_vazia');
}

// POST que aceita resposta binária (imagem) ou JSON
async function postJsonLoose(item, url, body) {
  const { url: u, headers } = applyAuth(item, url, { 'Content-Type': 'application/json', Accept: 'application/json, image/*' });
  const r = await safeFetch(u, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!r.ok) throw upstreamError(r.status, tryJson(r.contentType, r.buf.toString('utf8')), r.buf.toString('utf8'));
  if (/^image\//i.test(r.contentType)) return { json: null, r };
  const json = tryJson(r.contentType, r.buf.toString('utf8'));
  if (!json) throw new ApiError(502, 'A resposta do serviço não veio em JSON nem imagem.', 'resposta_invalida');
  return { json, r };
}

// ---------- laço com reserva ----------
async function run(type, provider, defaults, caller, filtro) {
  let cands = pickCandidates(type, provider, defaults);
  if (filtro) {
    cands = cands.filter(filtro);
    if (!cands.length) throw new ApiError(400, 'Veio foto/áudio anexado, mas nenhuma IA multimodal (que enxerga foto e ouve áudio, ex.: Gemini) está ativa/cadastrada. Cadastre uma no painel.', 'sem_ia_multimodal');
  }
  if (!cands.length) throw new ApiError(404, type === 'ia_texto' ? 'Nenhuma IA de texto ativa cadastrada. Cadastre no painel.' : 'Nenhuma IA de imagem ativa cadastrada. Cadastre no painel.', 'sem_provedor');
  const tentativas = [];
  for (let idx = 0; idx < cands.length; idx++) {
    const item = cands[idx];
    contarUso(item.alias); // NOVO (melhoria 2): conta também provedor explícito/imagem
    try {
      const out = await caller(item, idx === 0 || item.baseUrl === cands[0].baseUrl);
      cooldown.delete(item.alias);
      return { provider: item.alias, ...out, ...(tentativas.length ? { tentativas } : {}) };
    } catch (err) {
      const status = err.upstreamStatus || err.status || 0;
      if (err.codigo === 'sem_modelo' && cands.length === 1) throw err;
      markFail(item.alias, status);
      tentativas.push({ provider: item.alias, status, erro: err.message });
    }
  }
  throw new ApiError(502, 'Todos os provedores tentados falharam.', 'provedores_falharam', { tentativas });
}

// ---------- reserva 1min.AI (NOVO 20/12/2026, aprovado pelo dono) ----------
// As 3 chaves da 1min.AI (1min, 1min-2, 1min-3) falam outra língua: chave no
// cabeçalho API-KEY, pedido no formato UNIFY_CHAT_WITH_AI e resposta dentro de
// aiRecord.aiRecordDetail.resultObject[0]. Este é o tradutor do porteiro para
// elas. Como a 1min.AI funciona por créditos, elas são RESERVA no fim da fila:
// só entram se todas as IAs principais falharem, para não gastar crédito à toa.
// Com foto/áudio anexado elas NÃO entram (só multimodal, ex.: Gemini).
const ehReserva1min = (item) => /^1min(-\d+)?$/i.test(item.alias || '')
  || /api\.1min\.ai/i.test(item.baseUrl || '');
async function callText1min(item, o) {
  if (!item.apiKey) throw new ApiError(400, `O item "${item.alias}" está sem chave cadastrada.`, 'sem_chave');
  const base = String(item.baseUrl || 'https://api.1min.ai').replace(/\/+$/, '');
  const url = /\/api\/chat-with-ai$/.test(base) ? base : `${base}/api/chat-with-ai`;
  // o prompt já traz histórico/pergunta montados por quem chamou; o system vai na frente
  const prompt = o.system ? `${o.system}\n\n${o.prompt}` : o.prompt;
  const body = {
    type: 'UNIFY_CHAT_WITH_AI',
    model: item.model || 'gpt-4o-mini',
    promptObject: { prompt },
  };
  const { json } = await postJson(item, url, body, { 'API-KEY': item.apiKey });
  const detalhe = json && json.aiRecord && json.aiRecord.aiRecordDetail;
  const resultado = detalhe && detalhe.resultObject;
  const text = Array.isArray(resultado)
    ? resultado.filter((p) => typeof p === 'string').join('')
    : (typeof resultado === 'string' ? resultado : '');
  if (!text) throw new ApiError(502, 'A 1min.AI não devolveu texto.', 'resposta_vazia');
  return text;
}

// ---------- fila inteligente (NOVO 20/12/2026, melhoria 2) ----------
// Não é só revezamento: cada IA de texto tem um PERFIL pelo comportamento real
// do modelo, e a fila muda conforme a tarefa:
//  - tarefa "json" (decisão do chat: responder SÓ o JSON da ação): vai primeiro
//    para as mais obedientes em JSON/instrução;
//  - tarefa "conversa" (resposta solta ao usuário): vai primeiro para as mais
//    rápidas sem perder qualidade;
//  - foto/áudio ("multimodal"): continua só quem enxerga/ouve (Gemini).
// Dentro do grupo preferido o rodízio continua, parelho, com contador
// próprio por tarefa; as outras ficam de fallback
// logo atrás, ordenadas pela nota da tarefa; a reserva 1min.AI segue no fim.
// Perfis (notas de 0 a 10, pelo modelo de verdade, não pelo apelido):
//  - Gemini Flash-Lite: obedece instrução/JSON muito bem, rápido e multimodal.
//  - GLM (OpenRouter): forte em raciocínio/código e JSON, mas mais pesado/lento.
//  - Bionic (Groq gpt-oss-20b): o mais rápido da fila (Groq), JSON razoável.
//  - Nemotron Lightning (OpenRouter): feito para velocidade, JSON mais fraco.
//  - Liquid LFM 1.7B (OpenRouter): modelo bem pequeno, rápido mas o mais fraco
//    em instrução/JSON e qualidade — fica por último nas duas tarefas.
// Teto diário por chave: OpenRouter grátis é ~50 pedidos/dia, então teto 45
// (margem); Gemini/Bionic têm cota grátis bem maior, teto alto só de segurança.
// Quem passou de 90% do teto do dia é pulado (vai para o fim da fila); se
// todas passarem, usa a menos usada — nunca trava. Teto configurável por
// variável de ambiente TETO_DIARIO_<ALIAS> (ex.: TETO_DIARIO_OPENROUTER=40).
// O contador de uso mora na memória (zera se o Render reiniciar; o histórico
// no Mongo guarda o registro de cada chamada para conferir depois).
const usoDiario = new Map(); // alias -> { dia, usos }
function diaDeHoje() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bahia' });
}
function contarUso(alias) {
  const dia = diaDeHoje();
  const atual = usoDiario.get(alias);
  if (!atual || atual.dia !== dia) usoDiario.set(alias, { dia, usos: 1 });
  else atual.usos += 1;
}
function usoDeHoje(alias) {
  const atual = usoDiario.get(alias);
  return atual && atual.dia === diaDeHoje() ? atual.usos : 0;
}
function perfilDe(item) {
  const texto = [item.alias, item.baseUrl, item.model].join(' ').toLowerCase();
  if (/gemini|generativelanguage/.test(texto)) return { nome: 'gemini', json: 10, rapidez: 8, qualidade: 9, tetoPadrao: 1000 };
  if (/glm/.test(texto)) return { nome: 'glm', json: 9, rapidez: 5, qualidade: 9, tetoPadrao: 45 };
  if (/nemotron/.test(texto)) return { nome: 'nemotron', json: 5, rapidez: 9, qualidade: 6, tetoPadrao: 45 };
  if (/liquid|lfm/.test(texto)) return { nome: 'liquid', json: 3, rapidez: 8, qualidade: 3, tetoPadrao: 45 };
  if (/bi-nic|bionic|gpt-oss|groq/.test(texto)) return { nome: 'bionic', json: 7, rapidez: 10, qualidade: 7, tetoPadrao: 900 };
  if (/openrouter/.test(texto)) return { nome: 'openrouter', json: 5, rapidez: 6, qualidade: 6, tetoPadrao: 45 };
  return { nome: 'outra', json: 5, rapidez: 5, qualidade: 5, tetoPadrao: 200 };
}
function tetoDe(item) {
  const chave = 'TETO_DIARIO_' + String(item.alias || '').toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const daEnv = parseInt(process.env[chave], 10);
  return Number.isFinite(daEnv) && daEnv > 0 ? daEnv : perfilDe(item).tetoPadrao;
}
// Que tipo de tarefa é esta chamada? Quem chama pode dizer em o.tarefa
// ("json" | "conversa"); sem isso, lê o pedido: o passo de decisão do chat
// manda responder SÓ o JSON da ação (system com FERRAMENTAS/"acao"), o passo
// final manda responder ao usuário sem JSON, e tarefa interna do bot que
// pede JSON no system também conta como "json". O resto é conversa solta.
function inferirTarefa(o, temMidia) {
  if (temMidia) return 'multimodal';
  if (o && (o.tarefa === 'json' || o.tarefa === 'conversa')) return o.tarefa;
  const prompt = String((o && o.prompt) || '');
  const system = String((o && o.system) || '');
  if (/sem JSON/i.test(prompt)) return 'conversa';
  if (/SOMENTE com um bloco JSON|SOMENTE com o JSON|"acao"\s*:/.test(system + '\n' + prompt)) return 'json';
  if (/(responda|retorne|devolva)[^\n]{0,60}\b(somente|apenas|exclusivamente|só)\b[^\n]{0,40}\bjson\b/i.test(system)) return 'json';
  return 'conversa';
}
// NOVO (22/12/2026): o pedido traz link e pede pra olhar/ouvir o video?
function pedeOlharLinkDeVideo(o) {
  const texto = String((o && o.system) || '') + '\n' + String((o && o.prompt) || '');
  if (!/https?:\/\//i.test(texto)) return false;
  return /(assista|assistir|ou[çc]a|ouvir|veja|olhe|olhar|v[íi]deo|áudio|audio|legenda|idioma|dublado)/i.test(texto);
}
function notaDaTarefa(item, tarefa) {
  const p = perfilDe(item);
  if (tarefa === 'json') return p.json;
  if (tarefa === 'multimodal') return ehMultimodal(item) ? 10 : 0;
  return p.rapidez * 2 + p.qualidade; // conversa: velocidade sem perder qualidade
}
function filaInteligente(lista, o, temMidia) {
  const tarefa = inferirTarefa(o, temMidia);
  const corte = tarefa === 'json' ? 7 : tarefa === 'multimodal' ? 10 : 24;
  // grupo preferido ordenado pela nota e girado com contador próprio da
  // tarefa (rodízio parelho dentro do grupo); fallback atrás, ordenado pela
  // nota da tarefa (o mais capaz primeiro)
  const preferidos = rotate(
    lista.filter((i) => notaDaTarefa(i, tarefa) >= corte)
      .sort((a, b) => (notaDaTarefa(b, tarefa) - notaDaTarefa(a, tarefa)) || String(a.alias).localeCompare(String(b.alias))),
    'fila:' + tarefa,
  );
  const resto = lista.filter((i) => notaDaTarefa(i, tarefa) < corte)
    .sort((a, b) => notaDaTarefa(b, tarefa) - notaDaTarefa(a, tarefa));
  const ordenada = preferidos.concat(resto);
  // quem está perto do teto do dia é pulado (fim da fila, menos usada primeiro);
  // quem está em pausa por falha (cooldown) continua por último, como antes
  const pertoDoTeto = (i) => usoDeHoje(i.alias) >= tetoDe(i) * 0.9;
  const livres = ordenada.filter((i) => !pertoDoTeto(i) && !isCool(i.alias));
  const noTeto = ordenada.filter((i) => pertoDoTeto(i) && !isCool(i.alias))
    .sort((a, b) => (usoDeHoje(a.alias) / tetoDe(a)) - (usoDeHoje(b.alias) / tetoDe(b)));
  const emPausa = ordenada.filter((i) => isCool(i.alias));
  return livres.concat(noTeto, emPausa);
}

function generateText(provider, o) {
  const defaults = [cfg.DEFAULT_AI_PROVIDER, ...cfg.FALLBACK_AI_PROVIDER].filter(Boolean);
  const temMidia = !!(o.midias && o.midias.length);
  // RODÍZIO DO CÉREBRO (20/12/2026, aprovado pelo dono): sem provedor nem modelo
  // pedidos na mão, a IA que comanda reveza entre TODAS as IAs de texto ativas
  // (Bionic, Gemini, OpenRouter...), uma chamada para cada, em vez de depender
  // sempre da mesma. Se uma falhar (erro, limite, timeout), tenta a seguinte do
  // rodízio na mesma chamada e a que falhou entra em pausa (cooldown). Com
  // foto/áudio anexado, só IA multimodal (que enxerga/ouve, ex.: Gemini) entra
  // na lista, revezando entre elas. Pedido com provedor ou modelo explícito
  // segue pelo caminho antigo, sem mudar nada.
  if (!provider && !o.model) {
    return (async () => {
      let lista = store.all().filter((i) => i.enabled !== false && i.type === 'ia_texto');
      if (temMidia) lista = lista.filter(ehMultimodal);
      // NOVO (22/12/2026, aprovado pelo dono): pedido de texto com link de
      // video pra olhar/ouvir (equipe da casa no acervo) so vai pra IA
      // multimodal (Gemini), que acessa o link; as outras diziam que nao
      // acessam e o item era pulado. Conversa comum nao muda.
      if (!temMidia && pedeOlharLinkDeVideo(o)) lista = lista.filter(ehMultimodal);
      // NOVO (21/12/2026): link do YouTube so funciona no formato nativo do Gemini.
      if (temMidia && (o.midias || []).some((m) => m.tipo === 'youtube')) lista = lista.filter((i) => i.format === 'gemini');
      // NOVO (21/12/2026): gemini-nativo so acorda pra assistir YouTube; nao
      // entra no rodizio aprovado de conversa/foto/audio (mesma chave do gemini).
      if (!(o.midias || []).some((m) => m.tipo === 'youtube')) lista = lista.filter((i) => i.alias !== 'gemini-nativo');
      if (!lista.length) throw new ApiError(temMidia ? 400 : 404, temMidia
        ? 'Veio foto/áudio anexado, mas nenhuma IA multimodal (que enxerga foto e ouve áudio, ex.: Gemini) está ativa/cadastrada. Cadastre uma no painel.'
        : 'Nenhuma IA de texto ativa cadastrada. Cadastre no painel.', temMidia ? 'sem_ia_multimodal' : 'sem_provedor');
      lista = rotate(lista, temMidia ? 'cerebro-multimodal' : 'cerebro');
      lista = lista.filter((i) => !isCool(i.alias)).concat(lista.filter((i) => isCool(i.alias)));
      lista = filaInteligente(lista, o, temMidia); // NOVO (melhoria 2): perfil por tarefa + teto diário
      const tentativas = [];
      for (const item of lista.slice(0, o.maxTentativas || cfg.MAX_ATTEMPTS)) { // NOVO (21/12/2026): caminho rápido tenta uma vez só
        contarUso(item.alias); // NOVO (melhoria 2): conta o uso do dia desta chave
        try {
          const text = await callText(item, o, item.model);
          cooldown.delete(item.alias);
          return { provider: item.alias, model: item.model, text, ...(tentativas.length ? { tentativas } : {}) };
        } catch (err) {
          if (err.codigo === 'sem_modelo' && lista.length === 1) throw err;
          const status = err.upstreamStatus || err.status || 0;
          markFail(item.alias, status);
          tentativas.push({ provider: item.alias, status, erro: err.message });
        }
      }
      // RESERVA 1min.AI (20/12/2026): só chega aqui se as principais falharem.
      // Primeiro tenta as principais que ficaram fora do limite de tentativas,
      // depois as reservas 1min.AI em rodízio entre elas, com a mesma pausa
      // (cooldown) das principais. Com foto/áudio, reserva não entra.
      if (!temMidia) {
        for (const item of lista.slice(cfg.MAX_ATTEMPTS)) {
          contarUso(item.alias); // NOVO (melhoria 2)
          try {
            const text = await callText(item, o, item.model);
            cooldown.delete(item.alias);
            return { provider: item.alias, model: item.model, text, tentativas };
          } catch (err) {
            const status = err.upstreamStatus || err.status || 0;
            markFail(item.alias, status);
            tentativas.push({ provider: item.alias, status, erro: err.message });
          }
        }
        let reservas = store.all().filter((i) => i.enabled !== false && i.type === 'api' && ehReserva1min(i));
        reservas = rotate(reservas, 'cerebro-reserva');
        reservas = reservas.filter((i) => !isCool(i.alias)).concat(reservas.filter((i) => isCool(i.alias)));
        for (const item of reservas) {
          contarUso(item.alias); // NOVO (melhoria 2)
          try {
            const text = await callText1min(item, o);
            cooldown.delete(item.alias);
            return { provider: item.alias, model: item.model || 'gpt-4o-mini', text, reserva: true, tentativas };
          } catch (err) {
            const status = err.upstreamStatus || err.status || 0;
            markFail(item.alias, status);
            tentativas.push({ provider: item.alias, status, erro: err.message });
          }
        }
      }
      throw new ApiError(502, 'Todos os provedores tentados falharam.', 'provedores_falharam', { tentativas });
    })();
  }
  return run('ia_texto', provider, defaults, async (item, sameBase) => {
    const model = (sameBase && o.model) || item.model;
    const text = await callText(item, o, model);
    return { model, text };
  }, temMidia ? ehMultimodal : undefined);
}

function generateImage(provider, o) {
  const defaults = [cfg.DEFAULT_IMAGE_PROVIDER].filter(Boolean);
  return run('ia_imagem', provider, defaults, async (item, sameBase) => {
    const model = (sameBase && o.model) || item.model;
    const img = await callImage(item, o, model);
    return { model: model || undefined, ...img };
  });
}

module.exports = { generateText, generateImage, ehMultimodal };

// ---------- histórico de chamadas (NOVO 20/12/2026, melhoria 3) ----------
// Embrulha generateText/generateImage para registrar cada chamada de IA no
// histórico (lib/historico.js): quem chamou vem do contexto marcado na porta
// (middleware/diag.js), e daqui saem provider, modelo, tempo, reserva e as
// tentativas que falharam antes. Registrar nunca trava nem quebra a resposta.
const historico = require('./historico');
const _generateTextOriginal = generateText;
const _generateImageOriginal = generateImage;
async function comHistorico(tipo, o, chamar) {
  const ini = Date.now();
  const base = {
    tipo,
    prompt: o && o.prompt,
    comMidia: !!(o && o.midias && o.midias.length),
    tarefa: tipo === 'texto' ? inferirTarefa(o, !!(o && o.midias && o.midias.length)) : undefined, // NOVO (melhoria 2)
  };
  try {
    const r = await chamar();
    historico.registrar({
      ...base,
      ok: true,
      provider: r && r.provider,
      modelo: r && r.model,
      reserva: !!(r && r.reserva),
      tentativas: r && r.tentativas,
      ms: Date.now() - ini,
    });
    return r;
  } catch (err) {
    historico.registrar({
      ...base,
      ok: false,
      tentativas: err && err.detalhes && err.detalhes.tentativas,
      erro: err && err.message,
      ms: Date.now() - ini,
    });
    throw err;
  }
}
module.exports.generateText = (provider, o) => comHistorico('texto', o, () => _generateTextOriginal(provider, o));
module.exports.generateImage = (provider, o) => comHistorico('imagem', o, () => _generateImageOriginal(provider, o));
module.exports._testeFila = { inferirTarefa, perfilDe, filaInteligente, contarUso, usoDeHoje, tetoDe, usoDiario }; // NOVO (melhoria 2): só para teste local
