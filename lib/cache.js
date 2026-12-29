'use strict';
// NOVO (20/12/2026): cache por item (melhoria 4). Guarda a resposta REAL de
// uma API por alguns minutos, pra segunda chamada igual responder da memória:
// mais rápido e sem gastar o limite das APIs grátis. Nada simulado — é a
// resposta verdadeira, com prazo curto nos dados que mudam.
// NUNCA cacheia: IA (texto/imagem), mídia gerada, download, reserva 1min.AI,
// nem resposta de erro, nem mídia binária. Só GET de consulta.
const crypto = require('crypto');

const MAX_ENTRADAS = 500; // teto pra não estourar a memória do Render grátis
const MAX_BYTES_ENTRADA = 512 * 1024; // resposta maior que isso não entra

// Tempos padrão (segundos) por alias conhecido. O resto fica sem cache,
// a menos que o item tenha cacheSegundos próprio no cadastro.
const TEMPOS = [
  // clima e céu: muda devagar, 10 minutos
  [/clima|previsao|nascer-do-sol|marinha|qualidade-ar|noaa|usgs-terremotos/, 600],
  // dinheiro: cotação anda, 5 minutos
  [/cambio|ptax|bolsa|cripto|coinpaprika|yahoo-financas|banco-central|bcb-/, 300],
  // futebol: placar anda rápido, 1 minuto só
  [/futebol|espn|transfermarkt|formula1/, 60],
  // dado que quase nunca muda: 1 dia
  [/^cep$|cnpj|ibge|feriado|^paises$|bandeiras|universidades|fipe/, 86400],
];

// Quanto tempo este item pode ficar no cache (0 = nunca).
function tempoDoItem(item) {
  if (!item || !item.alias) return 0;
  // Trava dura: IA, download, imagem gerada e reserva nunca cacheiam,
  // nem se alguém escrever cacheSegundos no cadastro deles.
  if (item.type === 'ia_texto' || item.type === 'ia_imagem') return 0;
  if (item.group === 'download' || item.group === 'imagem-video') return 0;
  if (/^download-/.test(item.alias) || /^1min/.test(item.alias)) return 0;
  if (item.alias === 'whatsapp-meta') return 0;
  if (String(item.baseUrl || '').includes('{prompt}')) return 0;
  // Campo do cadastro manda (0 desliga até o padrão).
  if (typeof item.cacheSegundos === 'number' && Number.isFinite(item.cacheSegundos)) {
    return Math.max(0, Math.min(604800, Math.floor(item.cacheSegundos)));
  }
  for (const [re, seg] of TEMPOS) if (re.test(item.alias)) return seg;
  return 0;
}

const entradas = new Map(); // chave -> { expira, status, contentType, buf, guardadoEm }

function chaveDe(item, metodo, urlLimpa, corpo) {
  const resumoCorpo = corpo ? crypto.createHash('sha256').update(String(corpo)).digest('hex').slice(0, 16) : '';
  // urlLimpa é a URL ANTES da chave real entrar (applyAuth): segredo nunca
  // entra na chave do cache nem fica guardado aqui.
  return [item.alias, metodo, urlLimpa, resumoCorpo].join('|');
}

function limparExpiradas(agora) {
  for (const [k, e] of entradas) if (e.expira <= agora) entradas.delete(k);
}

// buscar() faz a chamada de verdade (safeFetch) e devolve
// { status, ok, contentType, buf, truncated, ms }.
// Devolve o mesmo formato + { cache: true|false, cacheIdadeSegundos? }.
async function comCache(item, metodo, urlLimpa, corpo, buscar) {
  const seg = tempoDoItem(item);
  // Só GET de consulta entra. POST pode ser ação (e a reserva 1min.AI é
  // POST): fora do cache, sempre ao vivo.
  if (!seg || String(metodo || 'GET').toUpperCase() !== 'GET') {
    const r = await buscar();
    return { ...r, cache: false };
  }
  const agora = Date.now();
  const chave = chaveDe(item, 'GET', urlLimpa, corpo);
  const guardada = entradas.get(chave);
  if (guardada && guardada.expira > agora) {
    // Renova a posição (mais recente) pra limpeza por teto tirar as velhas.
    entradas.delete(chave);
    entradas.set(chave, guardada);
    return {
      status: guardada.status,
      ok: true,
      contentType: guardada.contentType,
      buf: guardada.buf,
      truncated: false,
      ms: 0,
      cache: true,
      cacheIdadeSegundos: Math.floor((agora - guardada.guardadoEm) / 1000),
    };
  }
  if (guardada) entradas.delete(chave);
  const r = await buscar();
  const ct = String(r.contentType || '');
  const ehMidia = /^(image|audio|video)\//i.test(ct);
  // Só guarda sucesso de verdade, textual e de tamanho são.
  if (r.ok && !r.truncated && !ehMidia && r.buf && r.buf.length <= MAX_BYTES_ENTRADA) {
    limparExpiradas(agora);
    while (entradas.size >= MAX_ENTRADAS) {
      const maisVelha = entradas.keys().next().value;
      if (maisVelha === undefined) break;
      entradas.delete(maisVelha);
    }
    entradas.set(chave, {
      expira: agora + seg * 1000,
      guardadoEm: agora,
      status: r.status,
      contentType: r.contentType,
      buf: Buffer.from(r.buf),
    });
  }
  return { ...r, cache: false };
}

function resumoCache() {
  limparExpiradas(Date.now());
  return { entradas: entradas.size, maxEntradas: MAX_ENTRADAS };
}

module.exports = { comCache, tempoDoItem, resumoCache };

// ALIVIO DE MEMORIA (NOVO 29/12/2026, aprovado pelo dono): o cache
// tinha teto de entradas (500) e de cada resposta (512 KB), mas nao
// teto do TOTAL: no limite teorico eram 250 MB, metade da mesa de
// 512 MB. A versao abaixo e a mesma comCache de cima, so com teto
// de bytes do total (32 MB) jogando fora a entrada mais velha. A
// funcao original continua inteira acima; esta passa a ser a usada.
const MAX_BYTES_CACHE_TOTAL = 32 * 1024 * 1024;

function bytesDoCache() {
  let total = 0;
  for (const e of entradas.values()) total += e.buf ? e.buf.length : 0;
  return total;
}

async function comCacheV2(item, metodo, urlLimpa, corpo, buscar) {
  const seg = tempoDoItem(item);
  if (!seg || String(metodo || 'GET').toUpperCase() !== 'GET') {
    const r = await buscar();
    return { ...r, cache: false };
  }
  const agora = Date.now();
  const chave = chaveDe(item, 'GET', urlLimpa, corpo);
  const guardada = entradas.get(chave);
  if (guardada && guardada.expira > agora) {
    entradas.delete(chave);
    entradas.set(chave, guardada);
    return {
      status: guardada.status,
      ok: true,
      contentType: guardada.contentType,
      buf: guardada.buf,
      truncated: false,
      ms: 0,
      cache: true,
      cacheIdadeSegundos: Math.floor((agora - guardada.guardadoEm) / 1000),
    };
  }
  if (guardada) entradas.delete(chave);
  const r = await buscar();
  const ct = String(r.contentType || '');
  const ehMidia = /^(image|audio|video)\//i.test(ct);
  if (r.ok && !r.truncated && !ehMidia && r.buf && r.buf.length <= MAX_BYTES_ENTRADA) {
    limparExpiradas(agora);
    // Teto de bytes do total: sai a mais velha ate caber a nova.
    while (entradas.size && bytesDoCache() + r.buf.length > MAX_BYTES_CACHE_TOTAL) {
      entradas.delete(entradas.keys().next().value);
    }
    while (entradas.size >= MAX_ENTRADAS) {
      const maisVelha = entradas.keys().next().value;
      if (maisVelha === undefined) break;
      entradas.delete(maisVelha);
    }
    entradas.set(chave, {
      expira: agora + seg * 1000,
      guardadoEm: agora,
      status: r.status,
      contentType: r.contentType,
      buf: Buffer.from(r.buf),
    });
  }
  return { ...r, cache: false };
}

function resumoCacheV2() {
  limparExpiradas(Date.now());
  return {
    entradas: entradas.size,
    maxEntradas: MAX_ENTRADAS,
    bytes: bytesDoCache(),
    maxBytes: MAX_BYTES_CACHE_TOTAL,
  };
}

module.exports.comCache = comCacheV2;
module.exports.resumoCache = resumoCacheV2;
