'use strict';
// DIAMANTE BLACK — FASE 1 (NOVO 29/12/2026, aprovado pelo dono):
// encaixe da memoria viva do Onix (repo Diamante-Black/Diamante-Black,
// commit 01a538b, prova local 11/11) na Casa real, so acrescentando.
//
// - MongoDB: o MESMO da Casa (MONGODB_URI/MONGODB_DB ja no Render),
//   colecoes novas diamante_black_memorias/regras/conversas. Sem conta
//   nova, sem servico novo. Conexao preguicosa propria, no padrao que
//   lib/historico.js ja usa. Sem Mongo, a porta responde erro claro:
//   nunca finge que lembrou guardando na memoria do processo.
// - Cerebro: rodizio real da Casa (providers.generateText sem provedor
//   fixo), prompt = mensagem do pai, system = personalidade atual
//   inteira + alma do Diamante Black + regras + memorias achadas.
// - Chave: a rota nasce atras de requireMaster (server.js), entao quem
//   entra e o pai, nivel so_pai. Familia/publico so em fase futura,
//   com chave propria.
// - Liga/desliga: DIAMANTE_BLACK_LIGADO. O dono mandou ligar, entao o
//   padrao e LIGADO; DIAMANTE_BLACK_LIGADO=nao (ou 0/false/desligado)
//   desliga so esta porta, sem tocar no resto da Casa nem apagar a
//   memoria guardada no Mongo.
const express = require('express');
const cfg = require('./config');
const providers = require('./providers');
const { PERSONALIDADE_DIAMANTE_BOT } = require('./personalidade');
const { MemoriaDiamanteBlack, COLECOES } = require('./diamante-black-memoria');
const { criarHandlers } = require('../routes/diamante-black');
// NOVO (30/12/2026): busca conjunta no segundo armario (Onix).
const { buscarNoOnix, listarDocumentosNoOnix, configuracao: configuracaoOnix } = require('./diamante-black-busca-onix');
// NOVO (30/12/2026, passo 3): chave-filha propria do Diamante Black.
const { safeEqual } = require('./crypto');
// NOVO (30/12/2026): pesquisa internet reusando grupo busca da Casa.
const store = require('./store');
const buscaWeb = require('./busca');
// NOVO (30/12/2026): marcador de espaco do MongoDB (so numeros).
const { montarMarcador } = require('./diamante-black-marcador');
async function buscarInternet(consulta) { return buscaWeb.buscarWeb(store.all(), consulta, { maxResultados: 5 }); }
// NOVO (29/12/2026): tracos aprovados da alma, um por vez.
const { ALMA_VERSAO, tracosLigados, validarTracos } = require('./diamante-black-tracos');
// NOVO (29/12/2026): personalidade Grok verbatim na alma.
const { PERSONALIDADE_GROK_FONTE, PERSONALIDADE_GROK_VERBATIM } = require('./diamante-black-personalidade-grok');

function ligado() {
  const v = String(process.env.DIAMANTE_BLACK_LIGADO || '').trim().toLowerCase();
  return !['nao', 'não', '0', 'false', 'desligado', 'off'].includes(v);
}

// ---------- MongoDB preguicoso (mesmo padrao de lib/historico.js) ----------
let colecoes = null;
let banco = null; // NOVO 30/12: db pro dbStats do marcador
let conectando = null;
let mongoFalhouAte = 0;

async function obterColecoes() {
  if (colecoes) return colecoes;
  if (!cfg.MONGODB_URI) {
    throw new Error('MongoDB da Casa nao configurado (MONGODB_URI). Porta do Diamante Black fechada, nada fingido.');
  }
  if (Date.now() < mongoFalhouAte) {
    throw new Error('MongoDB da Casa indisponivel agora. Tenta de novo em 1 minuto.');
  }
  if (!conectando) {
    conectando = (async () => {
      const { MongoClient } = require('mongodb');
      const client = new MongoClient(cfg.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
      await client.connect();
      const db = client.db(cfg.MONGODB_DB);
      const cols = {
        memorias: db.collection(COLECOES.memorias),
        regras: db.collection(COLECOES.regras),
        conversas: db.collection(COLECOES.conversas),
        documentos: db.collection(COLECOES.documentos),
        pedacos: db.collection(COLECOES.pedacos),
      };
      // Indices so nas colecoes novas: busca por estado/importancia/data
      // e TTL da conversa guardada (expira_em e Date).
      await cols.memorias.createIndex({ estado: 1, importancia: -1, data: -1 });
      await cols.regras.createIndex({ estado: 1, data: -1 });
      await cols.conversas.createIndex({ expira_em: 1 }, { expireAfterSeconds: 0 });
      await cols.documentos.createIndex({ estado: 1, data: -1 });
      await cols.pedacos.createIndex({ estado: 1, importancia: -1, data: -1 });
      banco = db;
      colecoes = cols;
      return cols;
    })().catch((err) => {
      mongoFalhouAte = Date.now() + 60000;
      console.error('[diamante-black] MongoDB indisponivel:', err.message);
      throw new Error('MongoDB da Casa indisponivel: ' + err.message);
    }).finally(() => { conectando = null; });
  }
  return conectando;
}

// Colecao que so resolve na hora do uso: a Casa sobe sem esperar o
// Mongo, e cada operacao falha honesta se ele nao responder.
function colecaoPreguicosa(nome) {
  return {
    async insertOne(doc) { const cols = await obterColecoes(); return cols[nome].insertOne(doc); },
    // NOVO (30/12/2026): lote do alimentar sem teto.
    async insertMany(docs) { const cols = await obterColecoes(); return cols[nome].insertMany(docs); },
    async updateOne(filtro, atualizacao) { const cols = await obterColecoes(); return cols[nome].updateOne(filtro, atualizacao); },
    // NOVO (30/12/2026): excluir documento com confirmacao do pai.
    async deleteOne(filtro) { const cols = await obterColecoes(); return cols[nome].deleteOne(filtro); },
    async deleteMany(filtro) { const cols = await obterColecoes(); return cols[nome].deleteMany(filtro); },
    // NOVO (30/12/2026): contagem pro marcador de espaco.
    async countDocuments(filtro = {}) { const cols = await obterColecoes(); return cols[nome].countDocuments(filtro); },
    find(filtro = {}) {
      let ordem = null;
      let limite = null;
      let pulo = null; // NOVO (30/12/2026): busca em lotes
      const cursor = {
        sort(o) { ordem = o; return cursor; },
        limit(n) { limite = n; return cursor; },
        skip(n) { pulo = n; return cursor; },
        async toArray() {
          const cols = await obterColecoes();
          let c = cols[nome].find(filtro);
          if (ordem) c = c.sort(ordem);
          if (pulo) c = c.skip(pulo);
          if (limite) c = c.limit(limite);
          return c.toArray();
        },
      };
      return cursor;
    },
  };
}

// ---------- cerebro: rodizio real da Casa ----------
async function chamarCerebro({ prompt, mensagem, midias, timeoutMs }) {
  // NOVO (31/12/2026, ouvido dos 3 juntos): com audio, teto total
  // de ~20s no rodizio Gemini multimodal da Casa — ate 3 chaves,
  // ~6,5s pra cada, quem responder primeiro ganha. Sem audio,
  // tudo como ja estava.
  const temAudio = Boolean(midias && midias.some((m) => m.tipo === 'audio'));
  // NOVO (31/12/2026, video/foto dos 3 juntos): video teto ~35s,
  // foto/audio ~20s, sempre ate 3 chaves do rodizio multimodal.
  const temVideoFoto = Boolean(midias && midias.some((m) => ['video', 'youtube', 'imagem'].includes(m.tipo)));
  const r = await providers.generateText(undefined, {
    prompt: String(mensagem),
    system: prompt,
    max_tokens: 900,
    // NOVO (30/12/2026): foto anexada vai pro Gemini multimodal.
    midias: midias && midias.length ? midias : undefined,
    ...((temAudio || temVideoFoto) ? { timeoutMs: Math.floor((timeoutMs || 20000) / 3), maxTentativas: 3 } : {}),
  });
  return { texto: r.text, provider: r.provider, model: r.model };
}

// Quem passou pelo requireMaster e o pai: nivel so_pai nesta fase.
async function verificarChave() {
  return { ok: true, nivel: 'so_pai', quem: 'pai' };
}

// NOVO (30/12/2026, passo 3 do Onix): porta cliente com chave-filha
// propria (DIAMANTE_BLACK_KEY no Render da Casa; mesmo valor no
// Render do Onix, nunca em TXT). So conversar + documentos +
// estado. Ensinar/corrigir/alimentar continuam so na porta do pai.
// Nivel vem do corpo (nivel) ou cabecalho x-diamante-nivel, porque
// quem chama e o servidor da casa do Onix com o pai atras da tela.
const NIVEIS_CLIENTE = ['so_pai', 'familia', 'publico'];
async function verificarChaveCliente(req) {
  const esperada = String(process.env.DIAMANTE_BLACK_KEY || '').trim();
  if (!esperada) return { ok: false };
  const h = (req && req.headers) || {};
  const bearer = String(h.authorization || '').match(/^Bearer\s+(.+)$/i);
  const recebida = String(h['x-diamante-black-key'] || h['x-client-key'] || h['x-api-key'] || (bearer ? bearer[1] : '') || '').trim();
  if (!recebida || !safeEqual(recebida, esperada)) return { ok: false };
  const nivelBruto = String((req.body && req.body.nivel) || h['x-diamante-nivel'] || 'familia').trim().toLowerCase().replace('-', '_');
  return { ok: true, nivel: NIVEIS_CLIENTE.includes(nivelBruto) ? nivelBruto : 'familia', quem: 'diamante-black' };
}

function criarMemoria() {
  return new MemoriaDiamanteBlack({
    memorias: colecaoPreguicosa('memorias'),
    regras: colecaoPreguicosa('regras'),
    conversas: colecaoPreguicosa('conversas'),
    documentos: colecaoPreguicosa('documentos'),
    pedacos: colecaoPreguicosa('pedacos'),
  });
}

function criarRouter() {
  const memoria = criarMemoria();
  const handlers = criarHandlers({
    memoria,
    verificarChave,
    chamarCerebro,
    personalidadeAtual: PERSONALIDADE_DIAMANTE_BOT,
    ligado,
    buscarOnix: buscarNoOnix,
    listarDocumentosOnix: listarDocumentosNoOnix,
    buscarInternet,
  });
  const router = express.Router();
  router.post('/conversar', handlers.conversar);
  router.post('/ensinar', handlers.ensinar);
  router.post('/corrigir', handlers.corrigir);
  router.get('/memoria', handlers.listarMemoria);
  router.post('/alimentar', handlers.alimentar);
  // NOVO (30/12/2026): alimentar em fatias, sem teto de caracteres.
  router.post('/alimentar/iniciar', handlers.alimentarIniciar);
  router.post('/alimentar/parte', handlers.alimentarParte);
  router.post('/alimentar/finalizar', handlers.alimentarFinalizar);
  router.get('/documentos', handlers.listarDocumentos);
  router.post('/documentos/excluir', handlers.excluirDocumento); // NOVO 30/12: so pai, com confirmacao
  // NOVO (30/12/2026, pedido do dono): marcador de espaco do
  // MongoDB, so leitura e so numeros (sem titulo), atras da Chave
  // Mestra. Ideia do marcador da casa do Onix, refeita aqui.
  router.get('/marcador', async (req, res) => {
    try {
      await obterColecoes();
      const stats = await banco.command({ dbStats: 1, scale: 1 });
      const [documentos, pedacos, memorias, regras, conversas] = await Promise.all([
        colecoes.documentos.countDocuments({}), colecoes.pedacos.countDocuments({}),
        colecoes.memorias.countDocuments({}), colecoes.regras.countDocuments({}),
        colecoes.conversas.countDocuments({}),
      ]);
      return res.json(montarMarcador(stats, { documentos, pedacos, memorias, regras, conversas }));
    } catch (e) {
      return res.status(503).json({ ok: false, erro: 'Marcador indisponivel agora: ' + e.message });
    }
  });
  // Estado da porta (so atras da Chave Mestra): prova de versao/liga.
  router.get('/estado', (req, res) => res.json({
    ok: true,
    versao: 'diamante-black-fase3-2026-12-30', forma_resposta: 'descolada-sem-relatorio-2026-12-30', alimentar: 'sem-teto-fatias-titulo-automatico-duplicado-excluir-2026-12-30', busca_conjunta: 'onix-2026-12-30', onix: (() => { const c = configuracaoOnix(); return { ligada: c.ligada, url_configurada: Boolean(c.url), chave_configurada: c.temChave }; })(),
    ligado: ligado(),
    alma_versao: ALMA_VERSAO,
    tracos_ligados: tracosLigados().map((t) => ({ id: t.id, fonte: t.fonte, versao: t.versao })),
    tracos_total_caracteres: validarTracos().totalCaracteres,
    personalidade_grok: { fonte: PERSONALIDADE_GROK_FONTE, verbatim: true, caracteres: PERSONALIDADE_GROK_VERBATIM.length },
    colecoes: Object.values(COLECOES),
    porta_cliente: 'cliente-diamante-black-2026-12-30', poderes: 'pesquisa-internet-visao-foto-ouvido-audio-video-foto-3-juntos-2026-12-31', marcador: 'espaco-mongodb-2026-12-30',
    chave_filha_configurada: Boolean(String(process.env.DIAMANTE_BLACK_KEY || '').trim()),
  }));
  return router;
}

// NOVO (30/12/2026): porta cliente /cliente/diamante-black — mesma
// alma, mesmo cerebro, mesma memoria. So conversar, documentos e
// estado; ensinar/corrigir/alimentar nao existem aqui (404).
function criarRouterCliente() {
  const handlers = criarHandlers({
    memoria: criarMemoria(),
    verificarChave: verificarChaveCliente,
    chamarCerebro,
    personalidadeAtual: PERSONALIDADE_DIAMANTE_BOT,
    ligado,
    buscarOnix: buscarNoOnix,
    listarDocumentosOnix: listarDocumentosNoOnix,
    buscarInternet,
  });
  const router = express.Router();
  router.post('/conversar', handlers.conversar);
  router.get('/documentos', handlers.listarDocumentos);
  router.get('/estado', async (req, res) => {
    const acesso = await verificarChaveCliente(req);
    if (!acesso.ok) return res.status(401).json({ ok: false, erro: 'Chave nao aceita nesta porta.' });
    return res.json({ ok: true, porta: 'cliente-diamante-black-2026-12-30', ligado: ligado(),
      alma_versao: ALMA_VERSAO, nivel: acesso.nivel, quem: acesso.quem,
      // NOVO (31/12/2026): ouvido-audio na porta cliente.
      permissoes: ['conversar', 'documentos', 'estado', 'pesquisa-internet', 'visao-foto', 'ouvido-audio', 'video-3-juntos', 'foto-3-juntos'] });
  });
  return router;
}

module.exports = { criarRouter, criarRouterCliente, verificarChaveCliente, ligado };
