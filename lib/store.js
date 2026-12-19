'use strict';
// Registro de itens (APIs, IAs, URLs). Três camadas de persistência:
//   1) MongoDB (MONGODB_URI)  -> permanente, recomendado para muitos itens
//   2) REGISTRY_JSON          -> permanente, colado nas variáveis do Render
//   3) arquivo data/registry.json -> só cache temporário (some no Render grátis)
// Itens vindos das variáveis (OPENAI_API_KEY etc.) aparecem como "env-..." e são somente leitura.
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const { encrypt, decrypt, fingerprint } = require('./crypto');
const { sanitizeItem } = require('./items');
const { ApiError } = require('./errors');

const items = new Map(); // itens editáveis (alias -> item)
let envMap = new Map(); // itens das variáveis de ambiente
let col = null; // coleção do MongoDB (se houver)
let mode = 'memoria';
const warnings = [];
let fileTimer = null;

const file = () => path.join(cfg.DATA_DIR, 'registry.json');

function buildEnvItems() {
  const e = process.env;
  const out = new Map();
  const add = (o) => {
    try {
      const it = sanitizeItem({ description: 'Vindo das variáveis de ambiente', ...o });
      it.source = 'env';
      out.set(it.alias, it);
    } catch (err) { console.error('[env] item ignorado:', o.alias, err.message); }
  };
  if (e.OPENAI_API_KEY) add({ alias: 'env-openai', type: 'ia_texto', format: 'openai', baseUrl: e.OPENAI_BASE_URL || 'https://api.openai.com/v1', apiKey: e.OPENAI_API_KEY, authType: 'bearer', model: e.OPENAI_MODEL || '' });
  if (e.GROQ_API_KEY) add({ alias: 'env-groq', type: 'ia_texto', format: 'openai', baseUrl: 'https://api.groq.com/openai/v1', apiKey: e.GROQ_API_KEY, authType: 'bearer', model: e.GROQ_MODEL || '' });
  if (e.GEMINI_API_KEY) add({ alias: 'env-gemini', type: 'ia_texto', format: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: e.GEMINI_API_KEY, authType: 'header', authName: 'x-goog-api-key', model: e.GEMINI_MODEL || '' });
  if (e.OPENAI_COMPAT_BASE_URL && e.OPENAI_COMPAT_API_KEY) add({ alias: 'env-compat', type: 'ia_texto', format: 'openai', baseUrl: e.OPENAI_COMPAT_BASE_URL, apiKey: e.OPENAI_COMPAT_API_KEY, authType: 'bearer', model: e.OPENAI_COMPAT_MODEL || '' });
  if (e.IMAGE_API_URL) add({ alias: 'env-imagem', type: 'ia_imagem', format: e.IMAGE_API_FORMAT || 'openai', baseUrl: e.IMAGE_API_URL, apiKey: e.IMAGE_API_KEY || '', authType: e.IMAGE_API_KEY ? 'bearer' : 'none', model: e.IMAGE_API_MODEL || '' });
  return out;
}

function parseRegistryJson(text) {
  if (!text || !text.trim()) return [];
  let data;
  try { data = JSON.parse(text); } catch (err) {
    warnings.push('REGISTRY_JSON não é um JSON válido e foi ignorado.');
    console.error('[store] REGISTRY_JSON inválido:', err.message);
    return [];
  }
  const arr = Array.isArray(data) ? data : (data && Array.isArray(data.itens) ? data.itens : []);
  return fromList(arr).itens;
}

// Converte uma lista crua em itens válidos (aceita chaves em texto puro ou "enc:v1:").
function fromList(arr) {
  const itens = [];
  const erros = [];
  arr.forEach((raw, idx) => {
    try {
      const d = { ...raw };
      let keyError = false;
      if (typeof d.apiKey === 'string' && d.apiKey.startsWith('enc:v1:')) {
        try { d.apiKey = decrypt(d.apiKey); } catch { d.apiKey = ''; keyError = true; }
      }
      const it = sanitizeItem({ ...d, alias: d.alias || d._id }, null, { keepDates: true });
      if (it.alias.startsWith('env-')) throw new Error('apelidos "env-..." são reservados');
      if (keyError) it.keyError = true;
      itens.push(it);
    } catch (err) { erros.push(`item ${idx + 1}: ${err.message}`); }
  });
  return { itens, erros };
}

const toDoc = (it) => {
  const { keyError, source, ...rest } = it; // eslint-disable-line no-unused-vars
  return { _id: it.alias, ...rest, apiKey: encrypt(it.apiKey) };
};

function saveFileSoon() {
  if (fileTimer) return;
  fileTimer = setTimeout(() => {
    fileTimer = null;
    try {
      fs.mkdirSync(cfg.DATA_DIR, { recursive: true });
      const tmp = file() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ versao: 1, itens: [...items.values()].map(toDoc) }));
      fs.renameSync(tmp, file());
    } catch (err) { console.error('[store] não consegui gravar o arquivo local:', err.message); }
  }, 300);
  fileTimer.unref();
}

function loadFile() {
  try {
    const data = JSON.parse(fs.readFileSync(file(), 'utf8'));
    const { itens } = fromList(Array.isArray(data) ? data : data.itens || []);
    for (const it of itens) items.set(it.alias, it);
  } catch { /* sem arquivo ainda: tudo bem */ }
}

async function initMongo(seed) {
  let MongoClient;
  try { ({ MongoClient } = require('mongodb')); } catch { throw new Error('pacote "mongodb" não instalado'); }
  const client = new MongoClient(cfg.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  col = client.db(cfg.MONGODB_DB).collection('registry');
  const docs = await col.find({}).toArray();
  if (!docs.length && seed.length) {
    await col.insertMany(seed.map(toDoc));
    for (const it of seed) items.set(it.alias, it);
  } else {
    const { itens, erros } = fromList(docs);
    itens.forEach((it) => items.set(it.alias, it));
    erros.forEach((m) => console.error('[store] documento ignorado:', m));
  }
  mode = 'mongodb';
}

async function init() {
  envMap = buildEnvItems();
  const seed = parseRegistryJson(cfg.REGISTRY_JSON);
  if (cfg.MONGODB_URI) {
    try { await initMongo(seed); return; } catch (err) {
      col = null;
      warnings.push(`MongoDB indisponível (${err.message}). Rodando sem banco: mudanças feitas no painel podem se perder.`);
      console.error('[store] MongoDB falhou:', err.message);
    }
  }
  mode = cfg.REGISTRY_JSON ? 'registry_json+arquivo' : 'arquivo-temporario';
  for (const it of seed) items.set(it.alias, it);
  loadFile();
}

const all = () => [...envMap.values(), ...items.values()];
const get = (alias) => items.get(alias) || envMap.get(alias);
const getEditable = (alias) => items.get(alias);

async function persistOne(it) {
  if (col) await col.replaceOne({ _id: it.alias }, toDoc(it), { upsert: true });
  else saveFileSoon();
}

async function upsert(it) {
  if (it.alias.startsWith('env-')) throw new ApiError(400, 'Apelidos que começam com "env-" são reservados para as variáveis de ambiente.', 'alias_reservado');
  items.set(it.alias, it);
  await persistOne(it);
  return it;
}

async function remove(alias) {
  if (!items.delete(alias)) return false;
  if (col) await col.deleteOne({ _id: alias });
  else saveFileSoon();
  return true;
}

async function bulkUpsert(list) {
  for (const it of list) items.set(it.alias, it);
  if (col) {
    for (let i = 0; i < list.length; i += 500) {
      const ops = list.slice(i, i + 500).map((it) => ({ replaceOne: { filter: { _id: it.alias }, replacement: toDoc(it), upsert: true } }));
      await col.bulkWrite(ops, { ordered: false });
    }
  } else saveFileSoon();
}

async function replaceAll(list) {
  items.clear();
  for (const it of list) items.set(it.alias, it);
  if (col) {
    await col.deleteMany({});
    for (let i = 0; i < list.length; i += 500) await col.insertMany(list.slice(i, i + 500).map(toDoc));
  } else saveFileSoon();
}

function findDuplicate(baseUrl, apiKey) {
  const fp = fingerprint(baseUrl, apiKey || '');
  return all().find((it) => fingerprint(it.baseUrl, it.apiKey || '') === fp);
}

// Para exportar (com as chaves em texto puro, para colar no REGISTRY_JSON).
function exportable() {
  return [...items.values()].map((it) => {
    const { keyError, source, ...rest } = it; // eslint-disable-line no-unused-vars
    return rest;
  });
}

function stats() {
  const porTipo = {};
  const porGrupo = {};
  for (const it of all()) {
    porTipo[it.type] = (porTipo[it.type] || 0) + 1;
    if (it.group) porGrupo[it.group] = (porGrupo[it.group] || 0) + 1;
  }
  const avisos = [...warnings];
  if (mode === 'arquivo-temporario') avisos.push('Sem MongoDB nem REGISTRY_JSON: tudo que você cadastrar no painel some quando o Render reiniciar. Configure MONGODB_URI ou exporte o registro.');
  if (mode === 'registry_json+arquivo') avisos.push('Mudanças feitas no painel ficam só em arquivo temporário. Use "Exportar" e cole o JSON em REGISTRY_JSON (ou use MongoDB).');
  return { modo: mode, total: all().length, editaveis: items.size, porTipo, porGrupo, avisos };
}

module.exports = { init, all, get, getEditable, upsert, remove, bulkUpsert, replaceAll, findDuplicate, exportable, stats, fromList };
