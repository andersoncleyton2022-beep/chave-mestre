'use strict';
// BACKUP COM DESFAZER (NOVO 20/12/2026, aprovado pelo dono — melhoria 8,
// a última da lista): antes de editar ou apagar um item no painel, a versão
// anterior completa fica guardada por ~30 dias numa coleção separada
// ("backups") do mesmo MongoDB. Se apagar/editar errado, o botão
// "restaurar" no painel (aba Backup) volta o item como estava:
//   - foi apagado  -> recria com a versão guardada;
//   - foi editado  -> volta a versão anterior;
//   - foi criado   -> desfazer remove o item que acabou de nascer.
// Restaurar também gera backup do estado atual antes de mexer, então o
// próprio desfazer pode ser desfeito.
//
// Segurança: a chave do item NUNCA fica em claro no backup — vai
// criptografada ("enc:v1:", AES-256-GCM) igual já mora na coleção dos
// itens. A lista de backups devolve só resumo (apelido, ação, quando,
// dica da chave mascarada), nunca a chave nem a versão guardada.
//
// Como funciona (mesmo jeito do lib/historico.js):
// - Conexão própria e preguiçosa com o Mongo; índice TTL de 30 dias
//   (o próprio Mongo apaga o velho, sem robô de limpeza).
// - Guardar nunca quebra a edição/exclusão: a cópia entra na memória na
//   hora e a gravação no Mongo tem prazo curto; se o banco falhar, o
//   backup continua na memória até o serviço reiniciar.
// - Sem MongoDB, guarda os últimos 500 backups na memória.
const crypto = require('crypto');
const cfg = require('./config');
const store = require('./store');
const { encrypt, decrypt } = require('./crypto');
const { sanitizeItem, publicItem } = require('./items');
const { ApiError } = require('./errors');

const TRINTA_DIAS_SEGUNDOS = 30 * 24 * 60 * 60;
const MAX_MEMORIA = 500;
const memoria = []; // últimos backups (reserva quando não há Mongo)

let col = null; // coleção do MongoDB (conexão própria, preguiçosa)
let conectando = null; // promessa de conexão em andamento
let mongoFalhouAte = 0; // não tenta reconectar a cada chamada se o Mongo caiu

async function obterColecao() {
  if (col) return col;
  if (!cfg.MONGODB_URI) return null;
  if (Date.now() < mongoFalhouAte) return null;
  if (!conectando) {
    conectando = (async () => {
      const { MongoClient } = require('mongodb');
      const client = new MongoClient(cfg.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
      await client.connect();
      const c = client.db(cfg.MONGODB_DB).collection('backups');
      // TTL de 30 dias + índice para listar do mais novo para o mais velho.
      await c.createIndex({ emData: 1 }, { expireAfterSeconds: TRINTA_DIAS_SEGUNDOS });
      await c.createIndex({ emData: -1 });
      col = c;
      return c;
    })().catch((err) => {
      mongoFalhouAte = Date.now() + 60000; // tenta de novo só daqui a 1 minuto
      console.error('[backup] MongoDB indisponível, guardando só na memória:', err.message);
      return null;
    }).finally(() => { conectando = null; });
  }
  return conectando;
}

// Versão guardada do item: igual ao documento da coleção dos itens
// (lib/store.js toDoc) — chave criptografada, nunca em claro.
function versaoGuardada(item) {
  if (!item) return null;
  const { keyError, source, ...rest } = item; // eslint-disable-line no-unused-vars
  return { ...rest, apiKey: encrypt(item.apiKey || '') };
}

// Resumo seguro para a lista do painel: sem chave, sem URL com segredo.
function resumo(item) {
  if (!item) return null;
  const p = publicItem(item);
  return {
    type: p.type, format: p.format, model: p.model, group: p.group,
    description: p.description, enabled: p.enabled, keyHint: p.keyHint,
  };
}

function montarDoc(alias, acao, itemAnterior) {
  const agora = new Date();
  return {
    _id: crypto.randomBytes(12).toString('hex'),
    em: agora.toISOString(),
    emData: agora, // campo do índice TTL (o Mongo apaga após 30 dias)
    alias,
    acao, // 'criado' | 'editado' | 'apagado'
    item: versaoGuardada(itemAnterior), // null quando foi 'criado'
    resumo: resumo(itemAnterior),
  };
}

// Guarda a versão anterior ANTES da mudança. Nunca lança erro: se algo
// falhar, a edição/exclusão do dono segue normalmente (só fica sem backup,
// e o erro vai para o log). Devolve o id do backup (ou null).
async function guardar(alias, acao, itemAnterior) {
  try {
    const doc = montarDoc(alias, acao, itemAnterior || null);
    memoria.unshift(doc);
    if (memoria.length > MAX_MEMORIA) memoria.pop();
    // Grava no Mongo com prazo curto para não travar o painel se o banco
    // estiver lento/fora do ar — a cópia na memória já está guardada.
    const gravar = obterColecao()
      .then((c) => (c ? c.insertOne(doc) : null))
      .catch((err) => console.error('[backup] não consegui gravar no Mongo:', err.message));
    await Promise.race([gravar, new Promise((r) => setTimeout(r, 2500))]);
    return doc._id;
  } catch (err) {
    console.error('[backup] registro ignorado:', err.message);
    return null;
  }
}

function publico(doc) {
  return {
    id: doc._id,
    em: doc.em,
    alias: doc.alias,
    acao: doc.acao,
    resumo: doc.resumo || null,
    restauradoEm: doc.restauradoEm || null,
  };
}

// Backups recentes, do mais novo para o mais velho. Lê do Mongo quando ele
// está de pé (sobrevive a reinício do Render); senão, da memória.
async function listar(limite) {
  const n = Math.min(200, Math.max(1, parseInt(limite, 10) || 50));
  const c = await obterColecao().catch(() => null);
  if (c) {
    try {
      const docs = await c.find({}).sort({ emData: -1 }).limit(n).toArray();
      return { fonte: 'mongodb', retencaoDias: 30, backups: docs.map(publico) };
    } catch (err) {
      console.error('[backup] leitura do Mongo falhou, usando memória:', err.message);
    }
  }
  return {
    fonte: 'memoria',
    retencaoDias: 30,
    aviso: 'Sem MongoDB acessível: mostrando só os backups desde que o serviço ligou.',
    backups: memoria.slice(0, n).map(publico),
  };
}

async function achar(id) {
  const naMemoria = memoria.find((d) => d._id === id);
  if (naMemoria) return naMemoria;
  const c = await obterColecao().catch(() => null);
  if (c) {
    try { return await c.findOne({ _id: id }); } catch (err) {
      console.error('[backup] busca no Mongo falhou:', err.message);
    }
  }
  return null;
}

// Desfaz a mudança guardada nesse backup. Antes de mexer, guarda o estado
// atual (o desfazer também pode ser desfeito). Item de ambiente (env-...)
// nunca entra aqui: ele nem pode ser editado/apagado pelo painel.
async function restaurar(id) {
  const doc = await achar(String(id || ''));
  if (!doc) throw new ApiError(404, 'Backup não encontrado (pode ter passado dos 30 dias).', 'nao_encontrado');
  const atual = store.getEditable(doc.alias) || null;

  // Backup do estado atual, com a ação que o restaurar vai fazer nele.
  const acaoAgora = !doc.item ? 'apagado' : (atual ? 'editado' : 'criado');
  await guardar(doc.alias, acaoAgora, atual);

  let resultado;
  let item = null;
  if (!doc.item) {
    // Desfazer uma criação: o item não existia antes, então sai.
    await store.remove(doc.alias);
    resultado = 'removido';
  } else {
    const d = { ...doc.item };
    if (typeof d.apiKey === 'string' && d.apiKey.startsWith('enc:v1:')) d.apiKey = decrypt(d.apiKey);
    item = sanitizeItem(d, null, { keepDates: true });
    await store.upsert(item);
    resultado = atual ? 'revertido' : 'recriado';
  }

  // Marca que esse backup já foi usado (continua na lista até o TTL).
  doc.restauradoEm = new Date().toISOString();
  const c = await obterColecao().catch(() => null);
  if (c) {
    c.updateOne({ _id: doc._id }, { $set: { restauradoEm: doc.restauradoEm } })
      .catch((err) => console.error('[backup] não consegui marcar restaurado:', err.message));
  }
  return { alias: doc.alias, acao: doc.acao, resultado, item: item ? publicItem(item) : null };
}

module.exports = {
  guardar,
  listar,
  restaurar,
  // Só para o teste local provar gravação/restauração/TTL sem um Mongo de verdade.
  _teste: { definirColecao: (c) => { col = c; }, memoria },
};
