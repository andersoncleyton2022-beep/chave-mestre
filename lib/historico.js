'use strict';
// HISTÓRICO DE CHAMADAS (NOVO 20/12/2026, aprovado pelo dono — melhoria 3):
// guarda cada chamada de IA (texto e imagem) por ~7 dias no MongoDB, para
// saber quem chamou (bot, painel, porta), qual IA respondeu, quanto demorou,
// se caiu na reserva e por quê (tentativas/erros). Antes só existia o /diag,
// que esquece tudo quando o Render reinicia.
//
// Como funciona:
// - Coleção "historico" no mesmo MongoDB dos itens, com índice TTL de 7 dias
//   (o próprio Mongo apaga o que passar disso, sem robô de limpeza).
// - Gravar NUNCA trava nem quebra a resposta: é fire-and-forget com catch.
// - Sem MongoDB (ou com ele fora do ar), guarda as últimas 200 chamadas na
//   memória, igual ao /diag fazia — some no reinício, mas nada quebra.
// - NUNCA guarda chave, MASTER_KEY nem base64 de mídia. Do prompt guarda só
//   um resumo cortado (120 caracteres), já sem data URI/base64.
const { AsyncLocalStorage } = require('async_hooks');
const cfg = require('./config');

const SETE_DIAS_SEGUNDOS = 7 * 24 * 60 * 60;
const MAX_MEMORIA = 200;
const memoria = []; // últimas chamadas (reserva quando não há Mongo)
const als = new AsyncLocalStorage(); // origem da chamada atual (porta/método/req)

let col = null; // coleção do MongoDB (conexão própria, preguiçosa)
let conectando = null; // promessa de conexão em andamento
let mongoFalhouAte = 0; // não tenta reconectar a cada chamada se o Mongo caiu

// Marca a origem (ex.: porta /v1/chat/completions) para tudo que rodar dentro
// de fn — é assim que o registro sabe quem chamou sem mudar as assinaturas.
function comContexto(ctx, fn) {
  return als.run(ctx || {}, fn);
}
const contexto = () => als.getStore() || {};

// Limpa qualquer texto antes de guardar: tira data URI, base64 longo e
// qualquer sequência comprida sem espaços que pareça chave/token.
function resumir(texto, max) {
  const limpo = String(texto || '')
    .replace(/data:(image|audio|video)\/[^"\s]{20,}/g, 'data:$1/[mídia anexada]')
    .replace(/[A-Za-z0-9+/=_-]{40,}/g, '[trecho longo omitido]')
    .replace(/\s+/g, ' ')
    .trim();
  return limpo ? limpo.slice(0, max) : undefined;
}

function limparTentativas(tentativas) {
  if (!Array.isArray(tentativas) || !tentativas.length) return undefined;
  return tentativas.slice(0, 12).map((t) => ({
    provider: String((t && t.provider) || '').slice(0, 100) || undefined,
    status: Number(t && t.status) || 0,
    erro: resumir(t && t.erro, 160),
  }));
}

// Monta o documento do histórico a partir do que quem chamou informou e da
// origem marcada no contexto. Só entra campo conhecido e resumido.
function montarDoc(reg) {
  const ctx = contexto();
  const agora = new Date();
  const doc = {
    em: agora.toISOString(),
    emData: agora, // campo do índice TTL (o Mongo apaga após 7 dias)
    porta: String(reg.porta || ctx.porta || 'interno').slice(0, 120),
    metodo: String(reg.metodo || ctx.metodo || '').slice(0, 10) || undefined,
    modo: String(reg.modo || (ctx.req && ctx.req.modoChat) || '').slice(0, 20) || undefined,
    tipo: reg.tipo === 'imagem' ? 'imagem' : 'texto',
    tarefa: reg.tarefa ? String(reg.tarefa).slice(0, 30) : undefined, // NOVO (melhoria 2): json | conversa | multimodal
    ok: reg.ok !== false,
    provider: reg.provider ? String(reg.provider).slice(0, 100) : undefined,
    modelo: reg.modelo ? String(reg.modelo).slice(0, 200) : undefined,
    ms: Math.max(0, Math.round(Number(reg.ms) || 0)),
    reserva: reg.reserva === true ? true : undefined,
    comMidia: reg.comMidia === true ? true : undefined,
    promptResumo: resumir(reg.prompt, 120),
    tentativas: limparTentativas(reg.tentativas),
    erro: resumir(reg.erro, 200),
  };
  for (const k of Object.keys(doc)) if (doc[k] === undefined) delete doc[k];
  return doc;
}

async function obterColecao() {
  if (col) return col;
  if (!cfg.MONGODB_URI) return null;
  if (Date.now() < mongoFalhouAte) return null;
  if (!conectando) {
    conectando = (async () => {
      const { MongoClient } = require('mongodb');
      const client = new MongoClient(cfg.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
      await client.connect();
      const c = client.db(cfg.MONGODB_DB).collection('historico');
      // TTL de 7 dias + índice para listar do mais novo para o mais velho.
      await c.createIndex({ emData: 1 }, { expireAfterSeconds: SETE_DIAS_SEGUNDOS });
      await c.createIndex({ emData: -1 });
      col = c;
      return c;
    })().catch((err) => {
      mongoFalhouAte = Date.now() + 60000; // tenta de novo só daqui a 1 minuto
      console.error('[historico] MongoDB indisponível, guardando só na memória:', err.message);
      return null;
    }).finally(() => { conectando = null; });
  }
  return conectando;
}

// Registra uma chamada. Nunca lança erro e nunca espera o banco:
// quem chamou segue a vida e a gravação acontece atrás.
function registrar(reg) {
  try {
    const doc = montarDoc(reg || {});
    memoria.unshift(doc);
    if (memoria.length > MAX_MEMORIA) memoria.pop();
    obterColecao()
      .then((c) => (c ? c.insertOne(doc) : null))
      .catch((err) => console.error('[historico] não consegui gravar:', err.message));
  } catch (err) {
    console.error('[historico] registro ignorado:', err.message);
  }
}

// Últimas chamadas, da mais nova para a mais velha. Lê do Mongo quando ele
// está de pé (sobrevive a reinício do Render); senão, da memória.
async function listar(limite) {
  const n = Math.min(200, Math.max(1, parseInt(limite, 10) || 50));
  const c = await obterColecao().catch(() => null);
  if (c) {
    try {
      const docs = await c.find({}).sort({ emData: -1 }).limit(n).toArray();
      return {
        fonte: 'mongodb',
        retencaoDias: 7,
        chamadas: docs.map(({ _id, emData, ...resto }) => resto), // eslint-disable-line no-unused-vars
      };
    } catch (err) {
      console.error('[historico] leitura do Mongo falhou, usando memória:', err.message);
    }
  }
  return {
    fonte: 'memoria',
    retencaoDias: 7,
    aviso: 'Sem MongoDB acessível: mostrando só as chamadas desde que o serviço ligou.',
    chamadas: memoria.slice(0, n).map(({ emData, ...resto }) => resto), // eslint-disable-line no-unused-vars
  };
}

module.exports = {
  comContexto,
  contexto,
  registrar,
  listar,
  // Só para o teste local provar gravação/leitura/TTL sem um Mongo de verdade.
  _teste: { definirColecao: (c) => { col = c; }, memoria },
};
