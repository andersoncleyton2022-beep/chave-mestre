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
    // NOVO (25/12/2026, painel de projetos): só o NOME de quem chamou
    // ('dono', 'acervo', 'manga'...), vindo da chave que entrou
    // (middleware/auth.js marca req.projeto). A chave nunca é guardada.
    projeto: String(reg.projeto || ctx.projeto || (ctx.req && ctx.req.projeto) || '').slice(0, 40) || undefined,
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

// PAINEL DE PROJETOS (NOVO 25/12/2026, aprovado pelo dono): resumo real
// por projeto a partir deste histórico — chamadas/erros/tempo de hoje
// (desde inicioHoje) e a última chamada de cada um nos 7 dias guardados.
// Chamada antiga, de antes do painel, não tem nome guardado e entra como
// 'antes-do-painel': ela NÃO é atribuída a projeto nenhum, nada de chute.
// Lê do Mongo quando ele está de pé; senão, da memória (com aviso).
function resumirDocs(docs, inicioHoje) {
  const hoje = new Map();
  const ultimas = new Map();
  for (const d of docs) { // docs do mais novo para o mais velho
    const projeto = d.projeto || 'antes-do-painel';
    if (!ultimas.has(projeto)) {
      ultimas.set(projeto, { projeto, em: d.em, provider: d.provider, modelo: d.modelo, ok: d.ok !== false });
    }
    const quando = d.emData instanceof Date ? d.emData : new Date(d.em);
    if (quando >= inicioHoje) {
      const h = hoje.get(projeto) || { projeto, chamadas: 0, erros: 0, msTotal: 0 };
      h.chamadas++;
      if (d.ok === false) h.erros++;
      h.msTotal += Math.max(0, Number(d.ms) || 0);
      hoje.set(projeto, h);
    }
  }
  return { hoje: [...hoje.values()], ultimas: [...ultimas.values()] };
}

async function resumoPorProjeto(inicioHoje) {
  const inicio = inicioHoje instanceof Date ? inicioHoje : new Date(0);
  const c = await obterColecao().catch(() => null);
  if (c) {
    try {
      // Hoje: contagem de verdade no banco, sem teto de leitura.
      const hojeAgg = await c.aggregate([
        { $match: { emData: { $gte: inicio } } },
        {
          $group: {
            _id: { $ifNull: ['$projeto', 'antes-do-painel'] },
            chamadas: { $sum: 1 },
            erros: { $sum: { $cond: [{ $eq: ['$ok', false] }, 1, 0] } },
            msTotal: { $sum: { $ifNull: ['$ms', 0] } },
          },
        },
      ]).toArray();
      // Última chamada de cada projeto (7 dias do TTL): a mais nova de
      // cada nome, com a IA que respondeu.
      const ultimasAgg = await c.aggregate([
        { $sort: { emData: -1 } },
        {
          $group: {
            _id: { $ifNull: ['$projeto', 'antes-do-painel'] },
            em: { $first: '$em' },
            provider: { $first: '$provider' },
            modelo: { $first: '$modelo' },
            ok: { $first: '$ok' },
          },
        },
      ]).toArray();
      return {
        fonte: 'mongodb',
        hoje: hojeAgg.map((h) => ({ projeto: h._id, chamadas: h.chamadas, erros: h.erros, msTotal: h.msTotal })),
        ultimas: ultimasAgg.map((u) => ({ projeto: u._id, em: u.em, provider: u.provider, modelo: u.modelo, ok: u.ok !== false })),
      };
    } catch (err) {
      console.error('[historico] resumo por projeto no Mongo falhou, usando memória:', err.message);
    }
  }
  return {
    fonte: 'memoria',
    aviso: 'Sem MongoDB acessível: mostrando só as chamadas desde que o serviço ligou.',
    ...resumirDocs(memoria, inicio),
  };
}

// PAINEL DE LOGS (NOVO 28/12/2026, aprovado pelo dono): erros e avisos
// de chamada das últimas N horas, lidos do histórico de verdade (Mongo,
// 7 dias) — é o que faz o painel de logs sobreviver a reinício do
// Render. Erro = chamada que falhou; aviso = respondeu, mas alguma
// tentativa caiu no caminho ou precisou da reserva.
function docParaLog(d) {
  const tentativasRuins = (d.tentativas || []).filter((t) => t && (Number(t.status) >= 400 || t.erro));
  if (d.ok !== false && !tentativasRuins.length && !d.reserva) return null;
  const partes = [];
  if (d.erro) partes.push(d.erro);
  for (const t of tentativasRuins.slice(0, 3)) {
    partes.push((t.provider || 'IA') + (t.status ? ' ' + t.status : '') + (t.erro ? ': ' + t.erro : ''));
  }
  if (!partes.length && d.reserva) partes.push('respondeu pela reserva');
  return {
    em: d.em,
    nivel: d.ok === false ? 'erro' : 'aviso',
    origem: d.projeto || d.porta || 'casa',
    mensagem: resumir(partes.join(' · '), 300) || 'chamada com problema',
    provider: d.provider || undefined,
    ms: Math.max(0, Number(d.ms) || 0),
  };
}

async function errosRecentes(horas, limite) {
  const h = Math.min(24, Math.max(1, Number(horas) || 24));
  const n = Math.min(500, Math.max(1, parseInt(limite, 10) || 300));
  const desdeMs = Date.now() - h * 60 * 60 * 1000;
  const c = await obterColecao().catch(() => null);
  if (c) {
    try {
      const docs = await c.find({
        emData: { $gte: new Date(desdeMs) },
        $or: [{ ok: false }, { reserva: true }, { 'tentativas.status': { $gte: 400 } }],
      }).sort({ emData: -1 }).limit(n).toArray();
      return { fonte: 'mongodb', logs: docs.map(docParaLog).filter(Boolean) };
    } catch (err) {
      console.error('[historico] erros recentes no Mongo falhou, usando memória:', err.message);
    }
  }
  return {
    fonte: 'memoria',
    aviso: 'Sem MongoDB acessível: mostrando só desde que o serviço ligou.',
    logs: memoria
      .filter((d) => new Date(d.em).getTime() >= desdeMs)
      .map(docParaLog).filter(Boolean).slice(0, n),
  };
}

// BATIMENTO DOS PROJETOS (NOVO 28/12/2026, aprovado pelo dono): nas
// últimas 6 horas, por projeto — chamadas, erros, erros da última hora
// e a última chamada com o resultado dela. É dado real do histórico;
// quem transforma em 🟢🟡🔴 é lib/projetos.js, juntando com o ping no
// site de cada projeto.
async function resumoBatimento() {
  const agora = Date.now();
  const seisHorasAtras = new Date(agora - 6 * 60 * 60 * 1000);
  const umaHoraAtras = new Date(agora - 60 * 60 * 1000);
  const c = await obterColecao().catch(() => null);
  if (c) {
    try {
      const agg = await c.aggregate([
        { $match: { emData: { $gte: seisHorasAtras } } },
        { $sort: { emData: -1 } },
        {
          $group: {
            _id: { $ifNull: ['$projeto', 'antes-do-painel'] },
            chamadas6h: { $sum: 1 },
            erros6h: { $sum: { $cond: [{ $eq: ['$ok', false] }, 1, 0] } },
            erros1h: { $sum: { $cond: [{ $and: [{ $eq: ['$ok', false] }, { $gte: ['$emData', umaHoraAtras] }] }, 1, 0] } },
            ultimaEm: { $first: '$em' },
            ultimaOk: { $first: '$ok' },
          },
        },
      ]).toArray();
      return {
        fonte: 'mongodb',
        projetos: agg.map((a) => ({
          projeto: a._id, chamadas6h: a.chamadas6h, erros6h: a.erros6h,
          erros1h: a.erros1h, ultimaEm: a.ultimaEm, ultimaOk: a.ultimaOk !== false,
        })),
      };
    } catch (err) {
      console.error('[historico] batimento no Mongo falhou, usando memória:', err.message);
    }
  }
  const por = new Map();
  for (const d of memoria) { // da mais nova para a mais velha
    const quando = new Date(d.em).getTime();
    if (quando < seisHorasAtras.getTime()) continue;
    const projeto = d.projeto || 'antes-do-painel';
    const p = por.get(projeto) || { projeto, chamadas6h: 0, erros6h: 0, erros1h: 0, ultimaEm: d.em, ultimaOk: d.ok !== false };
    p.chamadas6h++;
    if (d.ok === false) { p.erros6h++; if (quando >= umaHoraAtras.getTime()) p.erros1h++; }
    por.set(projeto, p);
  }
  return { fonte: 'memoria', projetos: [...por.values()] };
}

module.exports = {
  comContexto,
  contexto,
  registrar,
  listar,
  resumoPorProjeto, // NOVO (25/12/2026): painel de projetos
  errosRecentes, // NOVO (28/12/2026): painel de logs ao vivo
  resumoBatimento, // NOVO (28/12/2026): batimento 🟢🟡🔴 dos projetos
  // Só para o teste local provar gravação/leitura/TTL sem um Mongo de verdade.
  _teste: { definirColecao: (c) => { col = c; }, memoria },
};
