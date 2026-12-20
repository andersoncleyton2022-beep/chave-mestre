'use strict';
// FILA DE DESEJOS (NOVO 20/12/2026, ordem de serviço aprovada pelo dono —
// Parte 1): "o que pediram e eu não soube fazer". Toda vez que um pedido
// não é atendido, anota aqui; o painel (aba Desejos) mostra o ranking do
// que mais pedem sem resposta, para o dono saber qual API cadastrar a seguir.
//
// Motivos: sem_api (nenhuma API cadastrada serve), api_falhou (chamou a API
// e o resultado final foi erro), sem_resultado (a API respondeu 200 mas sem
// dado útil) e ia_falhou (todas as IAs da fila falharam).
//
// Regras de ouro da ordem:
// - Gravação em segundo plano e silenciosa: NUNCA atrasa nem quebra a
//   resposta. Se o Mongo dos desejos cair, a Chave Mestra responde como hoje
//   (a anotação fica na memória até o serviço reiniciar).
// - Só o texto do pedido: nunca conteúdo de áudio/foto, nunca chave, nunca
//   resposta de API. Telefone/e-mail/link saem do exemplo; o texto guardado
//   é normalizado (minúsculas, sem acento, sem números/telefones/nomes).
// - Pedidos parecidos agrupam pelo texto normalizado (hash): repetir o
//   mesmo pedido soma "vezes" em vez de criar registro novo.
// - Limite de segurança: 5000 registros; "ignorados" com mais de 90 dias
//   são apagados sozinhos.
const crypto = require('crypto');
const cfg = require('./config');
const historico = require('./historico'); // contexto da porta que chamou (origem)

const MOTIVOS = ['sem_api', 'api_falhou', 'sem_resultado', 'ia_falhou'];
const STATUS = ['aberto', 'resolvido', 'ignorado'];
const MAX_REGISTROS = 5000;
const IGNORADO_DIAS = 90;
const memoria = new Map(); // hash -> documento (reserva sem Mongo / leitura rápida)

let col = null; // coleção do MongoDB (conexão própria, preguiçosa)
let conectando = null;
let mongoFalhouAte = 0; // não tenta reconectar a cada pedido se o Mongo caiu
let ultimaPoda = 0;

// ---------- limpeza do pedido (privacidade) ----------
// Exemplo: pedido original cortado em 200 caracteres, SEM telefone (e sem
// e-mail, link, @menção, número comprido ou trecho que pareça chave/token).
function limparExemplo(pedido) {
  return String(pedido || '')
    .replace(/^\s*\[[^\]\n]{1,80}\]:\s*/, '') // "[Nome]:" do grupo não é o pedido
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/(?:\+?55[\s.-]?)?(?:\(?\d{2}\)?[\s.-]?)?9\d{4}[\s.-]?\d{4}\b/g, '[telefone]')
    .replace(/\b\d[\d\s.-]{7,}\d\b/g, '[numero]')
    .replace(/@[A-Za-z0-9_.]{2,}/g, '[nome]')
    .replace(/[A-Za-z0-9+/=_-]{32,}/g, '[trecho omitido]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Palavras que não dizem o tema do pedido (saem do texto normalizado, para
// "me manda uma foto de dragão" e "manda foto de dragao" caírem no mesmo).
const PARADAS = new Set(('a o e de da do das dos em no na nos nas um uma uns umas me mim te se que qual quais como para pra por com sem ' +
  'manda mande enviar envia mostre mostra mostrar quero queria pode fazer faz ver hoje agora amanha ontem aqui favor obrigado obrigada meu minha numero telefone ' +
  'diamante bot chave mestra oficial ai ei ola oi bom dia tarde noite porfavor por favor').split(' '));
// Texto normalizado: minúsculas, sem acento, sem números/telefones e sem
// nomes de pessoas (palavra com inicial maiúscula no meio da frase sai).
function normalizarTexto(pedido) {
  const limpo = limparExemplo(pedido);
  const semNomes = limpo.split(/\s+/).filter((palavra, i) => {
    if (i === 0) return true;
    const p = palavra.replace(/[^\p{L}]/gu, '');
    return !(p.length > 2 && /^\p{Lu}\p{Ll}+$/u.test(p)); // "Maria", "Salvador" fora
  }).join(' ');
  const vistas = new Set();
  return norm(semNomes)
    .replace(/\[[a-z]+\]/g, ' ')
    .replace(/\d+/g, ' ')
    .split(/[^a-z]+/)
    .map((t) => (t.length > 4 && t.endsWith('s') ? t.slice(0, -1) : t))
    .filter((t) => {
      if ((!t || t.length < 3) && t !== 'tv' && t !== 'ia') return false;
      if (PARADAS.has(t) || vistas.has(t)) return false;
      vistas.add(t);
      return true;
    })
    .join(' ')
    .slice(0, 200);
}
const hashDe = (texto) => crypto.createHash('sha256').update(texto).digest('hex').slice(0, 32);

// Origem: quem chamou (Diamante Bot, painel, WhatsApp, porta...). Vem de
// quem anotou ou do contexto da porta marcado pelo middleware/diag.js.
function origemPadrao() {
  const ctx = historico.contexto();
  const porta = String(ctx.porta || '');
  if (porta.includes('/chat/completions')) return 'Diamante Bot';
  if (porta.includes('/webhook/whatsapp')) return 'WhatsApp (Meta)';
  if (porta.includes('/v1/chat')) return 'porta /v1/chat';
  if (porta.includes('/v1/ai')) return 'porta /v1/ai';
  return porta ? porta.slice(0, 60) : 'interno';
}
const limparOrigem = (o) => String(o || '').replace(/[^\p{L}\p{N} ._/-]/gu, '').trim().slice(0, 60) || origemPadrao();

async function obterColecao() {
  if (col) return col;
  if (!cfg.MONGODB_URI) return null;
  if (Date.now() < mongoFalhouAte) return null;
  if (!conectando) {
    conectando = (async () => {
      const { MongoClient } = require('mongodb');
      const client = new MongoClient(cfg.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
      await client.connect();
      const c = client.db(cfg.MONGODB_DB).collection('desejos');
      await c.createIndex({ hash: 1 }, { unique: true });
      await c.createIndex({ status: 1, vezes: -1, ultimaData: -1 });
      // Ignorado há mais de 90 dias some sozinho (TTL parcial do Mongo).
      await c.createIndex(
        { ultimaData: 1 },
        { expireAfterSeconds: IGNORADO_DIAS * 24 * 60 * 60, partialFilterExpression: { status: 'ignorado' } },
      );
      col = c;
      return c;
    })().catch((err) => {
      mongoFalhouAte = Date.now() + 60000; // tenta de novo só daqui a 1 minuto
      console.error('[desejos] MongoDB indisponível, guardando só na memória:', err.message);
      return null;
    }).finally(() => { conectando = null; });
  }
  return conectando;
}

// Poda de segurança (em segundo plano, no máximo 1x por hora): apaga
// ignorados velhos e, se passar de 5000, os mais fracos (menos vezes,
// mais antigos), ignorados/resolvidos primeiro. Nunca quebra nada.
function podar() {
  const agora = Date.now();
  if (agora - ultimaPoda < 60 * 60 * 1000) return;
  ultimaPoda = agora;
  const corte = new Date(agora - IGNORADO_DIAS * 24 * 60 * 60 * 1000);
  for (const [hash, d] of memoria) {
    if (d.status === 'ignorado' && new Date(d.ultima) < corte) memoria.delete(hash);
  }
  if (memoria.size > MAX_REGISTROS) {
    const peso = { ignorado: 0, resolvido: 1, aberto: 2 };
    [...memoria.values()]
      .sort((a, b) => peso[a.status] - peso[b.status] || a.vezes - b.vezes || String(a.ultima).localeCompare(String(b.ultima)))
      .slice(0, memoria.size - MAX_REGISTROS)
      .forEach((d) => memoria.delete(d.hash));
  }
  obterColecao().then(async (c) => {
    if (!c) return;
    await c.deleteMany({ status: 'ignorado', ultimaData: { $lt: corte } });
    const total = await c.countDocuments({});
    if (total > MAX_REGISTROS) {
      const fracos = await c.find({}).sort({ vezes: 1, ultimaData: 1 }).limit(total - MAX_REGISTROS).toArray();
      if (fracos.length) await c.deleteMany({ _id: { $in: fracos.map((d) => d._id) } });
    }
  }).catch((err) => console.error('[desejos] poda ignorada:', err.message));
}

// Anota um pedido não atendido. Quem chama NÃO espera (fire-and-forget):
// a memória soma na hora e o Mongo grava atrás. Nunca lança erro.
function anotar({ pedido, motivo, tentou, origem } = {}) {
  try {
    if (!MOTIVOS.includes(motivo)) return Promise.resolve(null);
    const texto = normalizarTexto(pedido);
    if (!texto) return Promise.resolve(null); // só tinha telefone/nome: nada a anotar
    const hash = hashDe(texto);
    const agora = new Date();
    const campos = {
      texto,
      exemplo: limparExemplo(pedido),
      origem: limparOrigem(origem),
      motivo,
      tentou: tentou ? String(tentou).slice(0, 100) : undefined,
      ultima: agora.toISOString(),
      ultimaData: agora,
    };
    const atual = memoria.get(hash);
    if (atual) {
      atual.vezes += 1;
      Object.assign(atual, campos);
      if (atual.tentou === undefined) delete atual.tentou;
    } else {
      memoria.set(hash, {
        _id: crypto.randomBytes(12).toString('hex'), hash, ...campos,
        vezes: 1, primeira: agora.toISOString(), primeiraData: agora, status: 'aberto',
      });
    }
    podar();
    return obterColecao().then(async (c) => {
      if (!c) return memoria.get(hash);
      const set = { ...campos };
      if (set.tentou === undefined) delete set.tentou;
      await c.updateOne(
        { hash },
        {
          $inc: { vezes: 1 },
          $set: set,
          $setOnInsert: {
            _id: (memoria.get(hash) || {})._id || crypto.randomBytes(12).toString('hex'),
            hash, primeira: campos.ultima, primeiraData: agora, status: 'aberto',
          },
        },
        { upsert: true },
      );
      return memoria.get(hash);
    }).catch((err) => {
      console.error('[desejos] não consegui gravar (resposta segue normal):', err.message);
      return memoria.get(hash);
    });
  } catch (err) {
    console.error('[desejos] anotação ignorada:', err.message);
    return Promise.resolve(null);
  }
}

const publico = (d) => ({
  id: String(d._id), texto: d.texto, exemplo: d.exemplo, origem: d.origem,
  motivo: d.motivo, tentou: d.tentou, vezes: d.vezes,
  primeira: d.primeira, ultima: d.ultima, status: d.status,
});

// Ranking para o painel: mais pedidos primeiro, com filtro por motivo,
// origem, status e período (dias). Lê do Mongo quando ele está de pé.
async function listar(filtros = {}) {
  const limite = Math.min(500, Math.max(1, parseInt(filtros.limite, 10) || 100));
  const dias = parseInt(filtros.periodo, 10) || 0;
  const corte = dias > 0 ? new Date(Date.now() - dias * 24 * 60 * 60 * 1000) : null;
  const bate = (d) => (!filtros.motivo || d.motivo === filtros.motivo)
    && (!filtros.origem || d.origem === filtros.origem)
    && (!filtros.status || d.status === filtros.status)
    && (!corte || new Date(d.ultima) >= corte);
  const c = await obterColecao().catch(() => null);
  if (c) {
    try {
      const q = {};
      if (filtros.motivo) q.motivo = filtros.motivo;
      if (filtros.origem) q.origem = filtros.origem;
      if (filtros.status) q.status = filtros.status;
      if (corte) q.ultimaData = { $gte: corte };
      const [docs, total, origens] = await Promise.all([
        c.find(q).sort({ vezes: -1, ultimaData: -1 }).limit(limite).toArray(),
        c.countDocuments(q),
        c.distinct('origem'),
      ]);
      return { fonte: 'mongodb', total, origens: origens.sort(), desejos: docs.map(publico) };
    } catch (err) {
      console.error('[desejos] leitura do Mongo falhou, usando memória:', err.message);
    }
  }
  const todos = [...memoria.values()];
  const filtrados = todos.filter(bate)
    .sort((a, b) => b.vezes - a.vezes || String(b.ultima).localeCompare(String(a.ultima)));
  return {
    fonte: 'memoria',
    aviso: 'Sem MongoDB acessível: mostrando só os desejos desde que o serviço ligou.',
    total: filtrados.length,
    origens: [...new Set(todos.map((d) => d.origem))].sort(),
    desejos: filtrados.slice(0, limite).map(publico),
  };
}

// Botões do painel: "Já cadastrei" (resolvido) e "Ignorar" (ignorado).
async function mudarStatus(id, status) {
  if (!STATUS.includes(status)) return null;
  let achado = null;
  for (const d of memoria.values()) if (String(d._id) === String(id)) achado = d;
  if (achado) { achado.status = status; achado.statusEm = new Date().toISOString(); }
  const c = await obterColecao().catch(() => null);
  if (c) {
    const r = await c.updateOne({ _id: String(id) }, { $set: { status, statusEm: new Date().toISOString() } });
    if (!r.matchedCount && !achado) return null;
    if (!achado) {
      const doc = await c.findOne({ _id: String(id) });
      return doc ? publico(doc) : null;
    }
  }
  return achado ? publico(achado) : null;
}

// Ao cadastrar uma API nova: desejos abertos parecidos com ela, para o
// painel sugerir marcar como "resolvido". Comparação simples por palavras
// em comum entre o pedido e apelido/descrição/categoria/palavras-chave.
async function parecidosComItem(item) {
  try {
    // Categoria fica fora: é genérica demais ("clima") e sugeriria desejo
    // que a API nova não resolve. Vale apelido, descrição e palavras-chave.
    const alvo = new Set(normalizarTexto([
      item && item.alias, item && item.description,
      ((item && item.palavrasChave) || []).join(' '),
    ].join(' ')).split(' ').filter((t) => t.length >= 4));
    if (!alvo.size) return [];
    const { desejos } = await Promise.race([
      listar({ status: 'aberto', limite: 500 }),
      new Promise((resolve) => setTimeout(() => resolve({ desejos: [] }), 1500)),
    ]);
    return desejos
      .map((d) => ({ d, comuns: d.texto.split(' ').filter((t) => alvo.has(t)).length }))
      .filter((x) => x.comuns >= 1)
      .sort((a, b) => b.comuns - a.comuns || b.d.vezes - a.d.vezes)
      .slice(0, 5)
      .map(({ d }) => ({ id: d.id, texto: d.texto, exemplo: d.exemplo, vezes: d.vezes, motivo: d.motivo }));
  } catch {
    return []; // sugestão nunca atrapalha o cadastro
  }
}

module.exports = {
  anotar, listar, mudarStatus, parecidosComItem,
  MOTIVOS, STATUS,
  // Só para o teste local provar normalização/agrupamento sem Mongo de verdade.
  _teste: { normalizarTexto, limparExemplo, memoria, definirColecao: (c) => { col = c; } },
};
