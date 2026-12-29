'use strict';
// Rotas que os seus outros projetos chamam (sempre com a Chave Mestra ou uma chave-filha).
const express = require('express');
const store = require('../lib/store');
const providers = require('../lib/providers');
const { safeFetch, isTextual, tryJson } = require('../lib/http');
const { applyAuth, publicItem } = require('../lib/items');
const { reqString, optString, optNumber, optInt } = require('../lib/validate');
const { ApiError } = require('../lib/errors');
const { responderChat, normalizarMidiasEntrada } = require('../lib/chat');
const diag = require('../middleware/diag');
const { comCache } = require('../lib/cache'); // NOVO (20/12/2026): cache por item (melhoria 4)
const { baixarTrechoYtdlpArquivo, baixarTrechoDriveArquivo } = require('../lib/baixar'); // NOVO (22/12/2026): casa baixa trecho do Drive pra equipe do acervo

const router = express.Router();
let ultimaChamada = null;
router.use((req, res, next) => { if (req.path !== '/ultima-chamada') ultimaChamada = { em: new Date().toISOString(), metodo: req.method, caminho: req.path, corpo: JSON.stringify(req.body || {}).replace(/data:(image|audio)\/[^"]{40,}/g, 'data:$1/[mídia anexada]').replace(/"[A-Za-z0-9+/=]{200,}"/g, '"[base64]"').slice(0, 1200) }; next(); });
router.get('/ultima-chamada', (req, res) => res.json({ ultimaChamada, ...diag.resumo() }));
// NOVO (23/12/2026): diagnostico do trecho Drive, so MASTER_KEY.
router.get('/diag-drive', async (req, res) => {
  // sem wrap aqui: wrap so e definido logo abaixo (usar antes derrubava a casa na subida)
  try {
    const { baixarTrechoDriveArquivo } = require('../lib/baixar');
    const link = String(req.query.link || '');
    const t0 = Date.now();
    const trecho = await baixarTrechoDriveArquivo(link, 45000).catch((e) => ({ erro: String(e && e.message || e) }));
    res.json({ ms: Date.now() - t0, baixou: !!(trecho && trecho.buf), bytes: trecho && trecho.buf ? trecho.buf.length : 0, mime: trecho && trecho.mime, erro: trecho && trecho.erro });
  } catch (e) { res.json({ baixou: false, bytes: 0, erro: String(e && e.message || e) }); }
});
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// POST /v1/ai  { prompt, provider?, model?, system?, temperature?, max_tokens?,
//                 midias?: [{tipo,mime,base64}] | imagem?/foto?/audio?: data URI }
// Com foto/áudio anexado, quem responde é a IA multimodal cadastrada (Gemini):
// ela enxerga a foto e ouve o áudio junto da pergunta.
router.post('/ai', wrap(async (req, res) => {
  const b = req.body || {};
  const midiasEntrada = normalizarMidiasEntrada(b);
  const r = await providers.generateText(optString(b.provider, 'provider', 100), {
    prompt: reqString(b.prompt || (midiasEntrada.length ? 'Descreva o que tem nesta mídia.' : ''), 'prompt'),
    midias: midiasEntrada.length ? midiasEntrada : undefined,
    system: optString(b.system, 'system'),
    model: optString(b.model, 'model', 200),
    temperature: optNumber(b.temperature, 0, 2, 'temperature'),
    max_tokens: optInt(b.max_tokens, 1, 64000, 'max_tokens'),
  });
  res.json({ ok: true, ...r });
}));


// Porta compativel com OpenAI: projetos que aceitam "Minha IA (propria)"
// com URL base + chave (ex.: painel BotMaster) plugam aqui e ganham a
// Chave Mestra inteira (IA traduz ao vivo + APIs cadastradas).
// URL base: https://chave-mestre.onrender.com/v1  chave: MASTER_KEY
router.get('/models', (req, res) => res.json({ object: 'list', data: [{ id: 'chave-mestra', object: 'model', owned_by: 'diamanteblack' }] }));
// ---- Como o /chat/completions decide o que fazer (para NÃO atrapalhar o que o bot já faz) ----
// "agente": a IA entende o pedido, chama as APIs cadastradas e devolve o resultado (conversa de grupo).
// "puro":   repassa o pedido para a IA de texto cadastrada como ela é, sem ferramentas — é o que
//           o bot precisa nas tarefas internas dele (escolher comando em JSON, resumos, traduções...).
// Regra automática: o Diamante Bot manda a conversa de grupo como "[Nome]: mensagem" => agente.
// Qualquer outra coisa => puro. Dá para forçar com o campo "model" (chave-mestra-agente /
// chave-mestra-puro) ou com a variável COMPLETIONS_MODE (auto | agent | plain) no Render.
const ASSINATURA_CONVERSA = /^\s*\[[^\]\n]{1,80}\]:\s/;
function decidirModo(prompt, b) {
  const env = String(process.env.COMPLETIONS_MODE || 'auto').toLowerCase();
  if (env === 'agent') return 'agente';
  if (env === 'plain') return 'puro';
  const m = String(b.model || '').toLowerCase();
  if (m === 'chave-mestra-agente') return 'agente';
  if (m === 'chave-mestra-puro') return 'puro';
  return ASSINATURA_CONVERSA.test(prompt) ? 'agente' : 'puro';
}
const textoDe = (m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((c) => c.text || '').join(' ') : '');
// NOVO (20/12/2026): foto/áudio que vem nas partes da mensagem (formato OpenAI:
// image_url com data URI, input_audio) não se perde mais: vai pro Gemini ver/ouvir.
const midiasDe = (m) => (m && Array.isArray(m.content) ? normalizarMidiasEntrada({ midias: m.content.filter((c) => c && (c.type === 'image_url' || c.type === 'input_audio')) }) : []);

async function gerarPuro(msgs, b, midiasEntrada) {
  const sistema = msgs.find((m) => m && m.role === 'system');
  const conversa = msgs.filter((m) => m && (m.role === 'user' || m.role === 'assistant'));
  const prompt = conversa.length <= 1
    ? textoDe(conversa[0] || {})
    : conversa.map((m) => (m.role === 'user' ? 'Usuário: ' : 'Assistente: ') + textoDe(m)).join('\n') + '\nAssistente:';
  // "model" só escolhe provedor se for o apelido (ou grupo) de uma IA de texto cadastrada
  const nome = String(b.model || '').toLowerCase();
  const ehProvedor = nome && store.all().some((i) => i.type === 'ia_texto' && i.enabled !== false && (i.alias === nome || i.group === nome));
  // NOVO (22/12/2026, aprovado pelo dono): pedido puro com link de video
  // (equipe da casa no acervo) - a casa baixa um trecho e entrega o arquivo
  // pra IA ouvir/ver, em vez de depender da IA abrir o link do Drive.
  // Link quebrado nunca vira prova: sem trecho, a IA recebe a ordem de
  // responder sem prova. Conversa do bot nao passa por aqui.
  let midias = midiasEntrada && midiasEntrada.length ? midiasEntrada : undefined;
  let sistemaTexto = sistema ? textoDe(sistema) : undefined;
  const linkVideo = (prompt.match(/https?:\/\/[^\s"'<>]+/i) || [])[0];
  if (!midias && linkVideo && /(assista|ou[çc]a|v[íi]deo|áudio|audio|idioma|dublado|legenda)/i.test((sistemaTexto || '') + ' ' + prompt)) {
    // NOVO (23/12/2026): Drive baixa so o comeco do arquivo (Range);
    // yt-dlp nao corta Drive e o filme inteiro estourava o teto.
    console.warn('[equipe-link] link=' + linkVideo.slice(0, 90));
    const trecho = /drive\.google\.com/i.test(linkVideo)
      ? await baixarTrechoDriveArquivo(linkVideo, 45000).catch(() => null)
      : await baixarTrechoYtdlpArquivo(linkVideo, 90, 45000).catch(() => null);
    if (trecho && trecho.buf && trecho.buf.length <= 8 * 1024 * 1024) {
      midias = [{ tipo: 'video', mime: trecho.mime || 'video/mp4', base64: trecho.buf.toString('base64') }];
    } else {
      sistemaTexto = (sistemaTexto || '') + '\nREGRA DA CASA: se nao conseguiu acessar/ouvir o video, responda sem prova (pula). Link quebrado ou inacessivel NUNCA e prova de idioma nem de conteudo.';
    }
  }
  const r = await providers.generateText(ehProvedor ? nome : undefined, {
    prompt: reqString(prompt || (midias && midias.length ? 'Descreva o que tem nesta mídia.' : ''), 'messages'),
    midias,
    system: sistemaTexto,
    temperature: optNumber(b.temperature, 0, 2, 'temperature'),
    max_tokens: optInt(b.max_tokens, 1, 64000, 'max_tokens'),
  });
  return r.text || '';
}

router.post('/chat/completions', wrap(async (req, res) => {
  const b = req.body || {};
  const msgs = Array.isArray(b.messages) ? b.messages : [];
  const ultima = [...msgs].reverse().find((m) => m && m.role === 'user');
  const prompt = ultima ? textoDe(ultima) : reqString(b.prompt, 'prompt');
  const historico = msgs.slice(0, -1).filter((m) => m && (m.role === 'user' || m.role === 'assistant')).map((m) => ({ r: m.role === 'user' ? 'u' : 'a', t: textoDe(m) }));
  const modo = decidirModo(prompt, b);
  req.modoChat = modo;
  res.setHeader('X-Chave-Mestra-Modo', modo);
  const midiasEntrada = midiasDe(ultima);
  const gerar = async () => (modo === 'agente'
    ? (await responderChat(prompt.replace(/^\s*\[[^\]\n]{1,80}\]:\s*/, '') || 'Descreva o que tem nesta mídia.', { midiasEntrada, origem: 'Diamante Bot', historico, remetente: (prompt.match(/^\s*\[([^\]\n]{1,80})\]:/) || [])[1] || '' })).text || '' // NOVO (fila de desejos): origem; NOVO (25/12/2026): remetente do [Nome]: e historico vao junto pro dono ser reconhecido e pra contagem do acervo
    : gerarPuro(msgs.length ? msgs : [{ role: 'user', content: prompt }], b, midiasEntrada));

  const id = 'chatcmpl-chave-mestra-' + Date.now();
  const criado = Math.floor(Date.now() / 1000);
  const modelo = b.model || 'chave-mestra';

  // Clientes que pedem stream:true esperam eventos SSE. Mandamos "ping" enquanto a IA trabalha
  // (evita o bot desistir por timeout) e depois a resposta inteira num pedaço só.
  if (b.stream === true) {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (res.flushHeaders) res.flushHeaders();
    const ping = setInterval(() => res.write(': ping\n\n'), 5000);
    const chunk = (delta, fim) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: criado, model: modelo, choices: [{ index: 0, delta, finish_reason: fim || null }] })}\n\n`;
    try {
      res.write(chunk({ role: 'assistant', content: await gerar() }));
    } catch (e) {
      res.write(chunk({ role: 'assistant', content: 'Ops, não consegui responder agora: ' + e.message }));
    }
    clearInterval(ping);
    res.write(chunk({}, 'stop'));
    res.write('data: [DONE]\n\n');
    return res.end();
  }

  const texto = await gerar();
  res.json({
    id, object: 'chat.completion', created: criado,
    model: modelo,
    choices: [{ index: 0, message: { role: 'assistant', content: texto }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
}));

// POST /v1/chat  { prompt|mensagem|message, provider?, historico?, midias?/imagem?/audio? }
// Porta única: a IA entende o pedido, chama a API cadastrada certa aqui dentro
// e devolve { text, midias } — o text já traz os links das mídias.
// É a porta para AutoResponder/WhatsApp e outros projetos: casa + chave + pedido.
//
// AutoResponder (app tkstudio.autoresponderforwa) fala outro formato: ele manda
// { appPackageName, messengerPackageName, query: { sender, message, isGroup,
// groupParticipant, ruleId, isTestMessage } } e espera de volta
// { replies: [{ message }] }. Detectamos esse formato e respondemos na língua
// dele, então no app é só: regra -> Web Server -> URL desta porta +
// header x-master-key com a Chave Mestra. Nada de campo de prompt pra montar.
const ehAutoResponder = (b) => !!(b && typeof b === 'object' && b.query && typeof b.query === 'object'
  && typeof b.query.message === 'string' && (b.appPackageName || b.messengerPackageName));

router.post('/chat', wrap(async (req, res) => {
  const b = req.body || {};
  if (ehAutoResponder(b)) {
    const mensagem = b.query.message.trim();
    if (!mensagem) return res.json({ replies: [] });
    try {
      const r = await responderChat(mensagem, { origem: 'AutoResponder', remetente: b.query.groupParticipant || b.query.sender || '' }); // NOVO (fila de desejos): origem; NOVO (25/12/2026): remetente pro dono ser reconhecido
      const texto = String(r.text || '').trim() || 'Não consegui concluir esse pedido.';
      return res.json({ replies: [{ message: texto }] });
    } catch (e) {
      // No WhatsApp, um erro em JSON genérico vira silêncio; melhor responder
      // uma frase curta do que deixar a pessoa sem resposta nenhuma.
      return res.json({ replies: [{ message: 'Ops, não consegui responder agora. Tenta de novo em instantes. 🙏' }] });
    }
  }
  const midiasEntrada = normalizarMidiasEntrada(b);
  const padrao = midiasEntrada.some((m) => m.tipo === 'audio') && !midiasEntrada.some((m) => m.tipo === 'imagem')
    ? 'O que diz este áudio? Transcreva e responda.' : 'O que tem nesta foto? Descreva.';
  const mensagem = reqString(b.prompt || b.mensagem || b.message || b.texto || (midiasEntrada.length ? padrao : ''), 'prompt');
  const r = await responderChat(mensagem, {
    // NOVO (fila de desejos): projeto que chamou pode se identificar em
    // "origem"/"projeto" no corpo ou no header x-origem (só o nome).
    origem: optString(b.origem || b.projeto || req.headers['x-origem'], 'origem', 60),
    provider: optString(b.provider, 'provider', 100),
    historico: Array.isArray(b.historico) ? b.historico : undefined,
    remetente: optString(b.remetente || b.nome || b.telefone || b.sender, 'remetente', 120), // NOVO (25/12/2026): quem mandou, pro dono ser reconhecido
    midiasEntrada,
  });
  res.json({ ok: true, ...r });
}));

// POST /v1/image  { prompt, provider?, size?, model? }
router.post('/image', wrap(async (req, res) => {
  const b = req.body || {};
  const size = optString(b.size, 'size', 20);
  if (size && !/^\d{2,5}x\d{2,5}$/.test(size)) throw new ApiError(400, 'O campo "size" precisa ser como 1024x1024.', 'campo_invalido');
  const r = await providers.generateImage(optString(b.provider, 'provider', 100), {
    prompt: reqString(b.prompt, 'prompt', 4000),
    size,
    model: optString(b.model, 'model', 200),
  });
  res.json({ ok: true, ...r });
}));

const BLOCKED_HEADERS = /^(host|content-length|connection|transfer-encoding|cookie|x-master-key)$/i;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

// POST /v1/proxy  { alias, path?, method?, body?, headers?, query? }
router.post('/proxy', wrap(async (req, res) => {
  const b = req.body || {};
  const alias = reqString(b.alias, 'alias', 100).toLowerCase();
  const item = store.get(alias);
  if (!item || item.enabled === false) throw new ApiError(404, `Alias "${alias}" não encontrado ou desativado. Veja GET /v1/registry.`, 'alias_nao_encontrado');
  if (item.baseUrl.includes('{prompt}')) throw new ApiError(400, 'Esse item é um modelo de imagem; use POST /v1/image.', 'use_image');

  const method = String(b.method || (b.body !== undefined ? 'POST' : 'GET')).toUpperCase();
  if (!METHODS.includes(method)) throw new ApiError(400, `Método inválido. Use: ${METHODS.join(', ')}.`, 'campo_invalido');

  // Monta a URL só a partir do item cadastrado (nada de URL livre de quem chama).
  const base = item.baseUrl.replace(/\/+$/, '');
  let p = optString(b.path, 'path', 2000) || '';
  if (p && !p.startsWith('/')) p = '/' + p;
  if (p.startsWith('//') || p.includes('\\') || p.includes('@') || /(^|\/)\.\.(\/|$)/.test(p)) throw new ApiError(400, 'Caminho (path) inválido.', 'campo_invalido');
  const url = new URL(base + p);
  if (url.origin !== new URL(base).origin) throw new ApiError(400, 'Caminho (path) inválido.', 'campo_invalido');
  if (b.query && typeof b.query === 'object') {
    for (const [k, v] of Object.entries(b.query)) {
      if (v === null || v === undefined) continue;
      if (['string', 'number', 'boolean'].includes(typeof v)) url.searchParams.set(k, String(v));
    }
  }

  const headers = { Accept: 'application/json, */*;q=0.5' };
  if (b.headers && typeof b.headers === 'object') {
    for (const [k, v] of Object.entries(b.headers)) {
      if (typeof v === 'string' && /^[A-Za-z0-9_-]+$/.test(k) && !BLOCKED_HEADERS.test(k)) headers[k] = v;
    }
  }
  let body;
  if (b.body !== undefined && method !== 'GET') {
    if (typeof b.body === 'string') body = b.body;
    else { body = JSON.stringify(b.body); if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json'; }
  }

  const a = applyAuth(item, url.toString(), headers); // a chave real entra aqui, no servidor
  // NOVO (20/12/2026): cache por item — 2ª chamada igual dentro do prazo
  // responde da memória (resposta real guardada), sem chamar fora de novo.
  const r = await comCache(item, method, url.toString(), body, () => safeFetch(a.url, { method, headers: a.headers, body }));
  const out = { ok: r.ok, status: r.status, ms: r.ms, contentType: r.contentType };
  if (r.cache) { out.cache = true; out.cacheIdadeSegundos = r.cacheIdadeSegundos; }
  if (r.truncated) out.truncado = true;
  if (isTextual(r.contentType)) {
    const text = r.buf.toString('utf8');
    const json = tryJson(r.contentType, text);
    out.body = json !== undefined ? json : text;
  } else out.bodyBase64 = r.buf.toString('base64');
  res.json(out);
}));

// GET /v1/registry — lista os itens, sem nunca mostrar chaves
router.get('/registry', (req, res) => {
  const itens = store.all().filter((i) => i.enabled !== false).map((i) => {
    const p = publicItem(i);
    return { alias: p.alias, tipo: p.type, formato: p.format, url: p.baseUrl, grupo: p.group || undefined, modelo: p.model || undefined, descricao: p.description, chave: p.keyHint || null };
  });
  res.json({ ok: true, total: itens.length, itens });
});

// NOVO (20/12/2026): GET /v1/capacidades — "o que sei fazer" ao vivo
// (melhoria 7). Total, categorias com contagem, lista resumida por
// categoria e as portas, sem nenhuma chave de item no retorno.
// Só a MASTER_KEY abre (chave-filha usa o /v1/registry).
router.get('/capacidades', (req, res) => {
  const cfg = require('../lib/config');
  const { safeEqual } = require('../lib/crypto');
  const auth = String(req.headers.authorization || '').trim();
  const chave = String(req.headers['x-master-key'] || (auth.match(/^Bearer\s+(.+)$/i) || [])[1] || '').trim();
  if (!chave || !safeEqual(chave, cfg.MASTER_KEY)) {
    throw new ApiError(401, 'Esta porta só abre com a MASTER_KEY (header x-master-key ou Authorization: Bearer).', 'nao_autorizado');
  }
  res.json(require('../lib/docs').resumoCapacidades(store.all()));
});

// NOVO (24/12/2026): diagnostico do audio do YouTube. Mostra o ultimo
// erro real do yt-dlp e o ultimo audio que baixou, sem chave nenhuma.
// Tambem serve de prova de que a versao nova entrou no ar.
router.get('/diag-audio-yt', (req, res) => {
  const baixar = require('../lib/baixar');
  res.json({
    ok: true, versao: 'audio-yt-v2-2026-12-24',
    ultimoErro: baixar.ultimoErroAudioYt ? baixar.ultimoErroAudioYt() : null,
    ultimoOk: baixar.ultimoOkAudioYt ? baixar.ultimoOkAudioYt() : null,
  });
});

// NOVO (24/12/2026): diagnostico da busca do YouTube com 5 resultados.
// Mostra os candidatos da ultima busca de audio/video e qual deles baixou,
// sem chave nenhuma. Tambem serve de prova de que a versao nova entrou.
router.get('/diag-busca-yt', (req, res) => {
  const chat = require('../lib/chat');
  res.json({
    ok: true, versao: 'busca-yt-5-2026-12-24',
    ultimo: chat.ultimoBuscaYt5 ? chat.ultimoBuscaYt5() : null,
  });
});

// NOVO (24/12/2026): diagnostico do geo-bypass Brasil do YouTube.
// Mostra a ultima tentativa (rotulo, se foi indisponivel, tempo e erro),
// sem chave nenhuma. Tambem serve de prova de que a versao nova entrou.
router.get('/diag-geo-yt', (req, res) => {
  const baixar = require('../lib/baixar');
  res.json({
    ok: true, versao: 'geo-yt-br-2026-12-24',
    ultimo: baixar.ultimoGeoYt ? baixar.ultimoGeoYt() : null,
  });
});

module.exports = router;

// NOVO (24/12/2026): diagnostico do rodizio de cookies do YouTube
// (duas contas) e do corte de tempo. Mostra as contas na lista, a
// ultima tentativa (porta, indisponivel, erro de conta, tempo e erro),
// sem chave nenhuma. Tambem serve de prova de que a versao nova entrou.
router.get('/diag-rodizio-yt', (req, res) => {
  const baixar = require('../lib/baixar');
  res.json({
    ok: true, versao: 'rodizio-yt-2contas-2026-12-24',
    contas: baixar.contasCookiesYt ? baixar.contasCookiesYt() : [],
    ultimo: baixar.ultimoRodizioYt ? baixar.ultimoRodizioYt() : null,
  });
});

// NOVO (24/12/2026): diagnostico do corte de tempo da busca YouTube
// (filtro regional + orcamento). Mostra a ultima busca com candidatos,
// filtrados regionais e se o orcamento estourou, sem chave nenhuma.
// Tambem serve de prova de que a versao nova entrou no ar.
router.get('/diag-tempo-yt', (req, res) => {
  const chat = require('../lib/chat');
  const baixar = require('../lib/baixar');
  res.json({
    ok: true, versao: 'tempo-yt-filtro-regional-2026-12-24',
    contas: baixar.contasCookiesYt ? baixar.contasCookiesYt() : [],
    ultimaBusca: chat.ultimoBuscaYt5 ? chat.ultimoBuscaYt5() : null,
    ultimaTentativa: baixar.ultimoRodizioYt ? baixar.ultimoRodizioYt() : null,
  });
});

// NOVO (25/12/2026): diagnostico da contagem do acervo + reconhecimento
// do dono. Mostra a ultima contagem real (total e divisao por tipo) e se
// o dono foi reconhecido nela, sem numero nem nome de ninguem. Tambem
// serve de prova de que a versao nova entrou no ar.
router.get('/diag-acervo-dono', (req, res) => {
  const chat = require('../lib/chat');
  res.json({
    ok: true, versao: 'acervo-dono-honesto-2026-12-25',
    ultimo: chat.ultimoAcervoDono ? chat.ultimoAcervoDono() : null,
  });
});

// NOVO (28/12/2026): diagnostico da musica uma so + reserva KnightBot.
// Mostra a ultima busca de audio com duracoes, filtrados e via do
// sucesso, e a ultima tentativa da reserva, sem chave nenhuma. Tambem
// serve de prova de que a versao nova entrou no ar.
router.get('/diag-audio-v3', (req, res) => {
  const chat = require('../lib/chat');
  const baixar = require('../lib/baixar');
  res.json({
    ok: true, versao: 'audio-duracao-knightbot-2026-12-28',
    ultimaBusca: chat.ultimoAudioV3 ? chat.ultimoAudioV3() : null,
    knightbot: baixar.ultimoKnightBot ? baixar.ultimoKnightBot() : null,
  });
});

// NOVO (28/12/2026): diagnostico da reserva de produtos (fake-store
// 403/Cloudflare -> frases/DummyJSON). Mostra a ultima tentativa com
// status dos dois lados, sem chave nenhuma. Tambem serve de prova de
// que a versao nova entrou no ar.
router.get('/diag-produtos-reserva', (req, res) => {
  const chat = require('../lib/chat');
  res.json({
    ok: true, versao: 'produtos-reserva-2026-12-28',
    ultimo: chat.ultimoReservaProdutos ? chat.ultimoReservaProdutos() : null,
  });
});

// NOVO (28/12/2026, aprovado pelo dono): diagnostico de clientes do
// yt-dlp num video que falha. SO a MASTER_KEY abre. Sem ?ultimo=1
// comeca a rodada em segundo plano (uma por vez) e responde na hora;
// com ?ultimo=1 so mostra o andamento/resultado guardado. Nenhum
// cookie nem chave no retorno.
router.get('/diag-yt-clientes', (req, res) => {
  const cfg = require('../lib/config');
  const { safeEqual } = require('../lib/crypto');
  const auth = String(req.headers.authorization || '').trim();
  const chave = String(req.headers['x-master-key'] || (auth.match(/^Bearer\s+(.+)$/i) || [])[1] || '').trim();
  if (!chave || !safeEqual(chave, cfg.MASTER_KEY)) {
    throw new ApiError(401, 'Esta porta só abre com a MASTER_KEY (header x-master-key ou Authorization: Bearer).', 'nao_autorizado');
  }
  const baixar = require('../lib/baixar');
  if (String(req.query.ultimo || '') === '1') {
    return res.json({ ok: true, versao: 'diag-yt-clientes-2026-12-28', ultimo: baixar.ultimoDiagYtClientes() });
  }
  const link = String(req.query.link || '');
  if (!/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)[A-Za-z0-9_-]{11}/.test(link)) {
    return res.status(400).json({ ok: false, erro: 'manda ?link= com um video do YouTube' });
  }
  const atual = baixar.ultimoDiagYtClientes();
  if (atual && atual.rodando) {
    return res.json({ ok: true, versao: 'diag-yt-clientes-2026-12-28', iniciado: false, ocupado: true, ultimo: atual });
  }
  baixar.diagnosticarYtClientes(link).catch(() => {});
  return res.json({ ok: true, versao: 'diag-yt-clientes-2026-12-28', iniciado: true });
});

// NOVO (28/12/2026, aprovado pelo dono): diagnostico unico do
// Invidious saindo do Render. SO a MASTER_KEY abre. Sem ?ultimo=1
// comeca a rodada em segundo plano (uma por vez) e responde na
// hora; com ?ultimo=1 so mostra andamento/resultado guardado.
// Nao entra no caminho do bot e nao devolve URL assinada.
router.get('/diag-invidious', (req, res) => {
  const cfg = require('../lib/config');
  const { safeEqual } = require('../lib/crypto');
  const auth = String(req.headers.authorization || '').trim();
  const chave = String(req.headers['x-master-key'] || (auth.match(/^Bearer\s+(.+)$/i) || [])[1] || '').trim();
  if (!chave || !safeEqual(chave, cfg.MASTER_KEY)) {
    throw new ApiError(401, 'Esta porta só abre com a MASTER_KEY (header x-master-key ou Authorization: Bearer).', 'nao_autorizado');
  }
  const baixar = require('../lib/baixar');
  if (String(req.query.ultimo || '') === '1') {
    return res.json({ ok: true, versao: 'diag-invidious-render-2026-12-28', ultimo: baixar.ultimoDiagInvidious() });
  }
  const link = String(req.query.link || '');
  if (!/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)[A-Za-z0-9_-]{11}/.test(link)) {
    return res.status(400).json({ ok: false, erro: 'manda ?link= com um video do YouTube' });
  }
  const atual = baixar.ultimoDiagInvidious();
  if (atual && atual.rodando) {
    return res.json({ ok: true, versao: 'diag-invidious-render-2026-12-28', iniciado: false, ocupado: true, ultimo: atual });
  }
  baixar.diagnosticarInvidious(link).catch(() => {});
  return res.json({ ok: true, versao: 'diag-invidious-render-2026-12-28', iniciado: true });
});

// NOVO (28/12/2026, mesmo diagnostico aprovado): segunda sonda
// do Invidious, depois do 403 nos metadados a partir do Render.
// SO a MASTER_KEY abre, uma rodada por vez, resultado guardado
// em ?ultimo=1, sem URL assinada no retorno.
router.get('/diag-invidious-v2', (req, res) => {
  const cfg = require('../lib/config');
  const { safeEqual } = require('../lib/crypto');
  const auth = String(req.headers.authorization || '').trim();
  const chave = String(req.headers['x-master-key'] || (auth.match(/^Bearer\s+(.+)$/i) || [])[1] || '').trim();
  if (!chave || !safeEqual(chave, cfg.MASTER_KEY)) {
    throw new ApiError(401, 'Esta porta só abre com a MASTER_KEY (header x-master-key ou Authorization: Bearer).', 'nao_autorizado');
  }
  const baixar = require('../lib/baixar');
  if (String(req.query.ultimo || '') === '1') {
    return res.json({ ok: true, versao: 'diag-invidious-render-v2-2026-12-28', ultimo: baixar.ultimoDiagInvidiousV2() });
  }
  const link = String(req.query.link || '');
  if (!/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)[A-Za-z0-9_-]{11}/.test(link)) {
    return res.status(400).json({ ok: false, erro: 'manda ?link= com um video do YouTube' });
  }
  const atual = baixar.ultimoDiagInvidiousV2();
  if (atual && atual.rodando) {
    return res.json({ ok: true, versao: 'diag-invidious-render-v2-2026-12-28', iniciado: false, ocupado: true, ultimo: atual });
  }
  baixar.diagnosticarInvidiousV2(link).catch(() => {});
  return res.json({ ok: true, versao: 'diag-invidious-render-v2-2026-12-28', iniciado: true });
});

// NOVO (28/12/2026, aprovado pelo dono): diagnostico da reserva
// Apify de video. Mostra contas cadastradas (so apelidos), ultima
// busca de video e ultima tentativa da reserva com tetos e uso do
// mes, sem token nenhum. Tambem serve de prova de que a versao
// nova entrou no ar.
router.get('/diag-video-apify', (req, res) => {
  const chat = require('../lib/chat');
  const baixar = require('../lib/baixar');
  res.json({
    ok: true, versao: 'video-apify-reserva-2026-12-28',
    contas: baixar.contasApify ? baixar.contasApify() : [],
    ultimaBusca: chat.ultimoVideoV3 ? chat.ultimoVideoV3() : null,
    apify: baixar.ultimoApify ? baixar.ultimoApify() : null,
  });
});

// NOVO (28/12/2026, pedido do dono): diagnostico dos tempos por
// etapa do video falado (cookies teto 18s -> Apify teto 38s por
// conta -> proxima conta com o resto). Prova de que a versao nova
// entrou no ar e mostra onde o tempo foi gasto, sem token nenhum.
router.get('/diag-video-apify-v2', (req, res) => {
  const chat = require('../lib/chat');
  const baixar = require('../lib/baixar');
  res.json({
    ok: true, versao: 'video-apify-tempos-2026-12-28',
    contas: baixar.contasApify ? baixar.contasApify() : [],
    tetos: { totalMs: 78000, cookiesMs: 18000, apifyContaMs: 32000 },
    ultimaBusca: chat.ultimoVideoV4 ? chat.ultimoVideoV4() : null,
    apify: baixar.ultimoApify ? baixar.ultimoApify() : null,
  });
});

// NOVO (28/12/2026, aprovado pelo dono): diagnostico da conta
// morta + filtro de duracao no video. Mostra contas cadastradas,
// vivas e marcadas mortas (so apelidos e motivo, sem token), a
// ultima busca de video com duracoes e filtrados, e a ultima
// tentativa da reserva. Prova de que a versao nova entrou no ar.
router.get('/diag-video-apify-v3', (req, res) => {
  const chat = require('../lib/chat');
  const baixar = require('../lib/baixar');
  res.json({
    ok: true, versao: 'video-duracao-conta-morta-2026-12-28',
    contas: baixar.contasApify ? baixar.contasApify() : [],
    contasVivas: baixar.contasVivasApify ? baixar.contasVivasApify() : [],
    contasMortas: baixar.contasMortasApify ? baixar.contasMortasApify() : [],
    tetos: { totalMs: 78000, cookiesMs: 18000, apifyCandidato1Ms: 32000, duracaoVideoSeg: 600 },
    ultimaBusca: chat.ultimoVideoV6 ? chat.ultimoVideoV6() : null,
    apify: baixar.ultimoApify ? baixar.ultimoApify() : null,
  });
});

// NOVO (28/12/2026, aprovado pelo dono): diagnostico da vigia dos
// cookies (18s sem baixar corta e pula; download andando estende
// ate 60s). Prova de que a versao nova entrou no ar.
router.get('/diag-cookies-vigia', (req, res) => {
  const baixar = require('../lib/baixar');
  res.json({
    ok: true, versao: 'cookies-prazo-vigia-2026-12-28',
    tetos: { totalMs: 78000, cookiesMs: 18000, cookiesEstendidoMs: 60000 },
    ultimoPrazo: baixar.ultimoPrazoYtV2 ? baixar.ultimoPrazoYtV2() : null,
  });
});

// NOVO (28/12/2026, prova do dono no grupo): diagnostico da V7 do
// video falado (cookies tentam ate 3 candidatos com pulo
// automatico). Mostra a ultima busca com etapas e tempos, sem
// token nenhum. Prova de que a versao nova entrou no ar.
router.get('/diag-video-cookies-v7', (req, res) => {
  const chat = require('../lib/chat');
  res.json({
    ok: true, versao: 'video-cookies-candidatos-v7-2026-12-28',
    tetos: { totalMs: 78000, cookiesCandidatos: 3, restoMinimoSeguinteMs: 28000 },
    ultimaBusca: chat.ultimoVideoV7 ? chat.ultimoVideoV7() : null,
  });
});

// ALIVIO DE MEMORIA (NOVO 29/12/2026, aprovado pelo dono): vigia de
// memoria da Casa — uso atual, pico desde que ligou, trabalho pesado
// rodando/na fila, teto de bytes do cache e da midia guardada. SO a
// MASTER_KEY abre. Tambem serve de prova de que a versao nova entrou.
router.get('/diag-memoria', (req, res) => {
  const cfg = require('../lib/config');
  const { safeEqual } = require('../lib/crypto');
  const auth = String(req.headers.authorization || '').trim();
  const chave = String(req.headers['x-master-key'] || (auth.match(/^Bearer\s+(.+)$/i) || [])[1] || '').trim();
  if (!chave || !safeEqual(chave, cfg.MASTER_KEY)) {
    throw new ApiError(401, 'Esta porta só abre com a MASTER_KEY (header x-master-key ou Authorization: Bearer).', 'nao_autorizado');
  }
  const baixar = require('../lib/baixar');
  res.json({
    ok: true,
    versao: 'alivio-memoria-2026-12-29',
    memoria: baixar.resumoMemoriaCasa ? baixar.resumoMemoriaCasa() : require('../lib/memoria').resumoMemoria(),
    cache: require('../lib/cache').resumoCache(),
    midiasGuardadas: require('../lib/midias').resumoMidias
      ? require('../lib/midias').resumoMidias() : null,
  });
});
