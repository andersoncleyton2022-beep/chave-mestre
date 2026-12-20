'use strict';
// BUSCA NA WEB (NOVO 20/12/2026, ordem de serviço aprovada pelo dono —
// Parte 2): quando a pergunta é sobre algo atual/desconhecido e NENHUMA API
// cadastrada serve, a IA pesquisa na internet pelas chaves do grupo "busca"
// (Tavily primeiro, Serper de reserva, Exa se cadastrar) e responde em
// português citando 2-3 fontes (título + link). Nada inventado: a resposta
// só usa o que a busca trouxe de verdade.
//
// Controle de cota (o plano grátis é pequeno):
// - Cache de 10 minutos para a mesma pergunta (não gastar crédito repetindo).
//   É o ÚNICO POST que cacheia, e só aqui: a chave do cache é a pergunta
//   normalizada, nunca a chave da API. POST de ação continua fora do cache
//   (ver lib/cache.js, que segue só GET).
// - Contador por chave (por mês no Tavily/Exa; total no Serper, que não
//   renova), guardado na coleção "busca_cota" do mesmo MongoDB. Ao chegar
//   em ~90% do limite, pula para a próxima do grupo; o painel mostra
//   "usadas este mês" ao lado de cada chave de busca (GET /admin/busca/uso).
// - Chave esgotada/inválida (401/402/403/429) é marcada no limite e a busca
//   cai na próxima sem o usuário perceber.
// Se tudo falhar, devolve ok:false e quem chamou responde honesto (e anota
// em Desejos com sem_resultado). Nunca lança erro pra cima.
const cfg = require('./config');
const { safeFetch, tryJson } = require('./http');
const { applyAuth } = require('./items');

const CACHE_MS = 10 * 60 * 1000; // 10 minutos, como manda a ordem
const MAX_CACHE = 200; // teto pra não estourar a memória do Render grátis
const MAX_TENTATIVAS = 3; // chaves tentadas por busca (uma consulta, rodízio interno)
const cachePerguntas = new Map(); // pergunta normalizada -> { expira, resultado }
const memoriaUso = new Map(); // alias -> usadas (período atual; reserva sem Mongo)

let col = null; // coleção "busca_cota" (conexão própria, preguiçosa)
let conectando = null;
let mongoFalhouAte = 0;
let usoCarregadoMes = ''; // mês que a memória reflete (vira o mês, recarrega)

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Pergunta normalizada pra chave do cache: minúsculas, sem acento, espaços
// arrumados. Número fica (pergunta com ano/número é outra pergunta).
const normalizarConsulta = (q) => norm(q).replace(/\s+/g, ' ').trim().slice(0, 300);

// Item de busca: grupo "busca" (jeito da ordem), categoria "busca" ou
// apelido conhecido (tavily/serper/exa), sempre ativo.
function ehBusca(item) {
  if (!item || item.enabled === false) return false;
  return item.group === 'busca' || item.categoria === 'busca' || /^(tavily|serper|exa)(-|$)/.test(String(item.alias || ''));
}
const itensBusca = (itens) => (itens || []).filter(ehBusca);

// Qual provedor é, pelo endereço/apelido (define corpo do pedido e leitura).
function provedorDe(item) {
  const alvo = norm((item.alias || '') + ' ' + (item.baseUrl || ''));
  if (alvo.includes('tavily')) return 'tavily';
  if (alvo.includes('serper')) return 'serper';
  if (alvo.includes('exa')) return 'exa';
  return 'generico';
}
// Tavily primeiro, Exa no meio, Serper de reserva (não renova: guarda pro aperto).
const PRIORIDADE = { tavily: 0, exa: 1, generico: 1, serper: 2 };

// Limite grátis de cada chave. Dá pra ajustar no Render sem mexer em código:
// BUSCA_LIMITE_TAVILY=1000, BUSCA_LIMITE_SERPER=2500...
function limiteDoItem(item) {
  const env = Number(process.env['BUSCA_LIMITE_' + String(item.alias || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_')]);
  if (Number.isFinite(env) && env > 0) return Math.floor(env);
  const p = provedorDe(item);
  if (p === 'serper') return 2500; // boas-vindas, uma vez só
  return 1000; // Tavily: 1.000 créditos/mês; Exa/genérico: teto de segurança
}
// Período do contador: mês (America/Bahia) ou "geral" no Serper, que não renova.
function periodoDoItem(item, agora = new Date()) {
  if (provedorDe(item) === 'serper') return 'geral';
  const partes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bahia', year: 'numeric', month: '2-digit' }).formatToParts(agora);
  const ano = partes.find((p) => p.type === 'year').value;
  const mes = partes.find((p) => p.type === 'month').value;
  return `${ano}-${mes}`;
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
      const c = client.db(cfg.MONGODB_DB).collection('busca_cota');
      col = c;
      return c;
    })().catch((err) => {
      mongoFalhouAte = Date.now() + 60000;
      console.error('[busca] MongoDB indisponível, contador só na memória:', err.message);
      return null;
    }).finally(() => { conectando = null; });
  }
  return conectando;
}

// Carrega o contador do período (uma vez por mês; sem Mongo, vale a memória).
async function carregarUso(itens) {
  const mes = periodoDoItem({ alias: 'tavily', baseUrl: 'https://api.tavily.com' });
  if (usoCarregadoMes === mes) return;
  usoCarregadoMes = mes;
  const c = await obterColecao().catch(() => null);
  if (!c) return;
  try {
    const aliases = itensBusca(itens).map((i) => i.alias);
    if (!aliases.length) return;
    const docs = await c.find({ alias: { $in: aliases }, periodo: { $in: [mes, 'geral'] } }).toArray();
    for (const d of docs) {
      const item = itensBusca(itens).find((i) => i.alias === d.alias);
      if (item && periodoDoItem(item) === d.periodo) memoriaUso.set(d.alias, Number(d.usadas) || 0);
    }
  } catch (err) {
    console.error('[busca] não consegui ler o contador (segue na memória):', err.message);
  }
}

// Soma 1 uso (ou marca no limite, quando a chave esgotou). Memória na hora,
// Mongo atrás, sem travar a resposta.
function registrarUso(item, usadas) {
  memoriaUso.set(item.alias, usadas);
  obterColecao().then(async (c) => {
    if (!c) return;
    await c.updateOne(
      { _id: item.alias + '|' + periodoDoItem(item) },
      { $set: { alias: item.alias, periodo: periodoDoItem(item), usadas, atualizadoEm: new Date().toISOString() } },
      { upsert: true },
    );
  }).catch((err) => console.error('[busca] contador não gravou (segue normal):', err.message));
}
const usadasDe = (item) => memoriaUso.get(item.alias) || 0;

// Corpo do pedido na língua de cada provedor (formatos da ordem de serviço).
function montarPedido(item, consulta, maxResultados) {
  const p = provedorDe(item);
  if (p === 'serper') return { path: '/search', body: { q: consulta, gl: 'br', hl: 'pt-br' } };
  if (p === 'exa') return { path: '/search', body: { query: consulta, numResults: maxResultados } };
  // Tavily (e genérico): include_answer traz uma resposta pronta junto.
  return { path: '/search', body: { query: consulta, max_results: maxResultados, include_answer: true } };
}

// Lê a resposta de cada provedor e normaliza: { resposta, fontes:[{titulo,url,resumo}] }.
function extrairResultados(item, json) {
  const fontes = [];
  const vistos = new Set();
  const empurrar = (titulo, url, resumo) => {
    const u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u) || vistos.has(u)) return;
    vistos.add(u);
    fontes.push({
      titulo: String(titulo || u).replace(/\s+/g, ' ').trim().slice(0, 160),
      url: u.slice(0, 500),
      resumo: String(resumo || '').replace(/\s+/g, ' ').trim().slice(0, 400),
    });
  };
  if (!json || typeof json !== 'object') return { resposta: '', fontes };
  const lista = Array.isArray(json.results) ? json.results
    : Array.isArray(json.organic) ? json.organic : [];
  for (const r of lista) {
    if (!r || typeof r !== 'object') continue;
    empurrar(r.title || r.titulo, r.url || r.link, r.content || r.snippet || r.text || r.resumo);
  }
  const resposta = String(json.answer || (json.answerBox && (json.answerBox.answer || json.answerBox.snippet)) || '')
    .replace(/\s+/g, ' ').trim().slice(0, 1200);
  return { resposta, fontes };
}

// Ordem do rodízio: quem está no limite (ou perto, >=90%) vai pro fim;
// Tavily antes do Serper; dentro do mesmo provedor, a chave menos usada
// primeiro (as duas do Tavily revezam e gastam parelho).
function ordenar(itens) {
  return [...itens].sort((a, b) => {
    const faixa = (i) => (usadasDe(i) >= limiteDoItem(i) ? 2 : usadasDe(i) >= limiteDoItem(i) * 0.9 ? 1 : 0);
    return faixa(a) - faixa(b)
      || PRIORIDADE[provedorDe(a)] - PRIORIDADE[provedorDe(b)]
      || (usadasDe(a) / limiteDoItem(a)) - (usadasDe(b) / limiteDoItem(b))
      || String(a.alias).localeCompare(String(b.alias));
  });
}

function guardarCache(chave, resultado) {
  const agora = Date.now();
  for (const [k, e] of cachePerguntas) if (e.expira <= agora) cachePerguntas.delete(k);
  while (cachePerguntas.size >= MAX_CACHE) cachePerguntas.delete(cachePerguntas.keys().next().value);
  cachePerguntas.set(chave, { expira: agora + CACHE_MS, resultado });
}

// A busca em si. opts: { maxResultados, chamar } — "chamar" só existe pro
// teste local trocar a rede por upstream falso; no ar é o safeFetch de sempre.
async function buscarWeb(itens, consulta, opts = {}) {
  const q = String(consulta || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const maxResultados = Math.min(10, Math.max(1, opts.maxResultados || 5));
  const disponiveis = itensBusca(itens);
  if (!q) return { ok: false, motivo: 'sem_consulta', resultados: [], tentativas: [] };
  if (!disponiveis.length) return { ok: false, motivo: 'sem_chave_busca', resultados: [], tentativas: [] };

  // Cache da pergunta repetida: responde da memória, sem gastar crédito.
  const chaveCache = normalizarConsulta(q) + '|' + maxResultados;
  const guardada = cachePerguntas.get(chaveCache);
  if (guardada && guardada.expira > Date.now()) {
    return { ...guardada.resultado, cache: true, cacheIdadeSegundos: Math.floor((Date.now() - (guardada.expira - CACHE_MS)) / 1000) };
  }
  if (guardada) cachePerguntas.delete(chaveCache);

  await carregarUso(itens);
  const tentativas = [];
  let viuSemResultado = false;
  for (const item of ordenar(disponiveis).slice(0, MAX_TENTATIVAS)) {
    const pedido = montarPedido(item, q, maxResultados);
    const urlLimpa = item.baseUrl.replace(/\/+$/, '') + pedido.path;
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    const a = applyAuth(item, urlLimpa, headers); // a chave real entra aqui, nunca sai
    let r;
    try {
      r = opts.chamar
        ? await opts.chamar(item, a.url, a.headers, JSON.stringify(pedido.body))
        : await safeFetch(a.url, { method: 'POST', headers: a.headers, body: JSON.stringify(pedido.body) });
    } catch (err) {
      tentativas.push({ alias: item.alias, erro: String(err.message || err).slice(0, 160) });
      continue; // rede/timeout: tenta a próxima chave
    }
    if (r.ok) {
      registrarUso(item, usadasDe(item) + 1); // crédito gasto de verdade
      const json = tryJson(r.contentType, r.buf.toString('utf8'));
      const { resposta, fontes } = extrairResultados(item, json);
      if (fontes.length) {
        const resultado = {
          ok: true, consulta: q, resposta, resultados: fontes.slice(0, maxResultados),
          aliasUsado: item.alias, cache: false, tentativas,
          cota: { alias: item.alias, usadas: usadasDe(item), limite: limiteDoItem(item) },
        };
        guardarCache(chaveCache, resultado);
        return resultado;
      }
      viuSemResultado = true;
      tentativas.push({ alias: item.alias, status: r.status, semResultado: true });
      continue; // respondeu mas sem fonte: tenta a próxima (no máximo as 3)
    }
    tentativas.push({ alias: item.alias, status: r.status });
    // Esgotou a cota ou a chave morreu: marca no limite pra pular ela nas
    // próximas e cai na seguinte sem o usuário perceber.
    if ([401, 402, 403, 429].includes(r.status)) registrarUso(item, limiteDoItem(item));
  }
  return {
    ok: false,
    motivo: viuSemResultado ? 'sem_resultado' : 'busca_falhou',
    consulta: q, resultados: [], tentativas,
  };
}

// "Usadas este mês" de cada chave de busca, pro painel mostrar e avisar
// quando alguma passar de ~90% do limite grátis.
async function usoBusca(itens) {
  await carregarUso(itens);
  const chaves = ordenar(itensBusca(itens)).map((item) => {
    const limite = limiteDoItem(item);
    const usadas = usadasDe(item);
    return {
      alias: item.alias, provedor: provedorDe(item), usadas, limite,
      periodo: periodoDoItem(item),
      percentual: limite ? Math.round((usadas / limite) * 100) : 0,
      pertoLimite: usadas >= limite * 0.9,
      esgotada: usadas >= limite,
    };
  });
  const avisos = chaves.filter((c) => c.pertoLimite).map((c) => (c.esgotada
    ? `A chave de busca "${c.alias}" chegou no limite grátis (${c.usadas}/${c.limite}); a busca já está usando a próxima do grupo.`
    : `A chave de busca "${c.alias}" está perto do limite grátis (${c.usadas}/${c.limite}); a busca já pula pra próxima.`));
  return { chaves, avisos };
}

module.exports = {
  ehBusca, itensBusca, buscarWeb, usoBusca, limiteDoItem,
  // Só para o teste local provar rodízio/cota/cache sem rede nem Mongo de verdade.
  _teste: {
    normalizarConsulta, montarPedido, extrairResultados, ordenar, memoriaUso, cachePerguntas,
    definirColecao: (c) => { col = c; usoCarregadoMes = ''; },
    definirUso: (alias, usadas) => memoriaUso.set(alias, usadas),
    limpar: () => { memoriaUso.clear(); cachePerguntas.clear(); usoCarregadoMes = ''; },
  },
};
