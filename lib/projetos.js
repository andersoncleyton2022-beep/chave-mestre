'use strict';
// PAINEL DE PROJETOS (NOVO 25/12/2026, aprovado pelo dono): cada chave-filha
// ganha NOME, para o painel mostrar um cartão por projeto (Diamante Bot,
// Acervo, Diamante Mangá e espaço pros próximos) só com dado de verdade do
// histórico. Nada simulado: número que a Casa não tem, o painel não mostra.
//
// Como o nome é descoberto, sem trocar chave nenhuma em projeto nenhum:
// - A ordem das chaves em CLIENT_KEYS é a ordem em que foram criadas:
//   a 1ª é a do Acervo (22/12) e a 2ª é a do Mangá (23/12). Esses dois
//   nomes são o padrão, então ninguém precisa mexer em variável nenhuma.
// - Se um dia a variável CLIENT_KEY_NAMES existir no Render da Casa
//   (ex.: "acervo,manga,bot"), ela manda na ordem e o cartão do projeto
//   novo nasce sozinho quando a chave-filha dele entrar na lista.
// - O Diamante Bot ainda entra com a MASTER_KEY; até ganhar chave-filha
//   própria (passo separado, com a Esmeralda), o cartão dele fica marcado
//   "aguardando chave própria", sem número inventado.
// - A chave em si nunca é guardada: no histórico vai só o nome do projeto.
const cfg = require('./config');
const historico = require('./historico');

// Projetos conhecidos, na ordem dos cartões. Projeto novo que ganhar nome
// em CLIENT_KEY_NAMES e não estiver aqui entra depois destes, sozinho.
const CONHECIDOS = [
  { id: 'bot', nome: 'Diamante Bot', icone: '🤖' },
  { id: 'acervo', nome: 'Acervo', icone: '🎬' },
  { id: 'manga', nome: 'Diamante Mangá', icone: '📚' },
  // NOVO (25/12/2026, supervisora do Mangá): chave-filha própria dela,
  // reserva da Casa quando a cota da OpenRouter acabar. Cartão separado
  // do Mangá para o dono acompanhar o gasto dela sem misturar com balões
  // e robô 1. Ela é a 3ª filha criada, então entra na 3ª posição.
  { id: 'supervisora-manga', nome: 'Supervisora do Mangá', icone: '🩺' },
];

// Nome padrão pela posição em CLIENT_KEYS (ordem de criação das filhas).
const PADRAO_POR_POSICAO = ['acervo', 'manga', 'supervisora-manga'];

function slug(nome) {
  return String(nome || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

// Nome do projeto dono da chave-filha na posição i de CLIENT_KEYS.
function nomeDaFilha(i) {
  const nomes = (cfg.CLIENT_KEY_NAMES || []).map(slug).filter(Boolean);
  return nomes[i] || PADRAO_POR_POSICAO[i] || ('projeto-' + (i + 1));
}

// Quem chamou, a partir da chave apresentada: 'dono' (MASTER_KEY, inclui
// os testes do painel e, por enquanto, o Diamante Bot), o nome do projeto
// (chave-filha) ou null (chave que não confere). A comparação segura da
// chave continua no middleware/auth.js; aqui só traduz posição -> nome.
function projetoDaPosicao(i) {
  return nomeDaFilha(i);
}

// Início do dia de hoje no fuso do dono (America/Bahia, UTC-3 sem horário
// de verão), para "chamadas hoje" virar à meia-noite dele, não à do servidor.
function inicioDoDiaBahia(agora) {
  const d = agora instanceof Date ? agora : new Date();
  const bahia = new Date(d.getTime() - 3 * 60 * 60 * 1000);
  return new Date(Date.UTC(bahia.getUTCFullYear(), bahia.getUTCMonth(), bahia.getUTCDate(), 3, 0, 0));
}

// Monta os cartões juntando: projetos conhecidos + nomes que já têm
// chave-filha + nomes que já apareceram no histórico. Estatística só do
// histórico real (resumoPorProjeto); sem chamada registrada com nome, o
// cartão diz isso honestamente em vez de mostrar zero fingido de hoje —
// zero de hoje com última chamada antiga é verdade e aparece como zero.
async function painel() {
  const inicioHoje = inicioDoDiaBahia();
  const resumo = await historico.resumoPorProjeto(inicioHoje);
  const hojePor = new Map((resumo.hoje || []).map((h) => [h.projeto, h]));
  const ultimaPor = new Map((resumo.ultimas || []).map((u) => [u.projeto, u]));

  const comFilha = new Set();
  (cfg.CLIENT_KEYS || []).forEach((_, i) => comFilha.add(nomeDaFilha(i)));

  const ids = [];
  for (const p of CONHECIDOS) if (!ids.includes(p.id)) ids.push(p.id);
  for (const id of comFilha) if (!ids.includes(id)) ids.push(id);
  for (const id of ultimaPor.keys()) {
    if (id && id !== 'dono' && id !== 'antes-do-painel' && !ids.includes(id)) ids.push(id);
  }

  const cartoes = ids.map((id) => {
    const conhecido = CONHECIDOS.find((p) => p.id === id);
    const hoje = hojePor.get(id);
    const ultima = ultimaPor.get(id);
    const temFilha = comFilha.has(id);
    return {
      id,
      nome: conhecido ? conhecido.nome : id,
      icone: conhecido ? conhecido.icone : '🧩',
      chaveFilha: temFilha,
      situacao: temFilha
        ? (ultima ? 'chamando' : 'aguardando-primeira-chamada')
        : 'aguardando-chave-propria',
      chamadasHoje: hoje ? hoje.chamadas : 0,
      errosHoje: hoje ? hoje.erros : 0,
      tempoMedioMsHoje: hoje && hoje.chamadas ? Math.round(hoje.msTotal / hoje.chamadas) : null,
      ultimaChamada: ultima ? ultima.em : null,
      ultimaIa: ultima ? (ultima.provider || null) : null,
      ultimoModelo: ultima ? (ultima.modelo || null) : null,
    };
  });

  return {
    versao: 'painel-projetos-2026-12-25',
    fonte: resumo.fonte,
    retencaoDias: 7,
    desde: inicioHoje.toISOString(),
    aviso: resumo.aviso || null,
    // Chamadas de antes do painel não têm nome de projeto guardado; elas
    // não são atribuídas a ninguém (nada de chutar de quem eram).
    chamadasSemNomeHoje: (hojePor.get('antes-do-painel') || {}).chamadas || 0,
    chamadasDoDonoHoje: (hojePor.get('dono') || {}).chamadas || 0,
    projetos: cartoes,
    proximoProjeto: {
      nome: 'Próximo projeto',
      icone: '➕',
      situacao: 'espaco-guardado',
      comoNasce: 'Cadastrar nome em CLIENT_KEY_NAMES e a chave-filha em CLIENT_KEYS, na mesma posição. O cartão nasce sozinho.',
    },
  };
}

// BATIMENTO 🟢🟡🔴 (NOVO 28/12/2026, aprovado pelo dono): sinal em
// tempo real em cada cartão, só com dado real, de duas fontes:
// 1) ping de verdade no site de cada projeto (Bot, Acervo, Mangá) —
//    respondeu, está de pé; não respondeu, caiu ou está dormindo;
// 2) erros recentes das chamadas dele à Casa (histórico, 6h/1h) —
//    site de pé mas errando muito é instável 🟡, não verde.
// A Supervisora mora dentro do Mangá e não tem site próprio: o sinal
// dela vem só das chamadas dela à Casa, e silêncio nela é normal
// (reserva: só chama quando a OpenRouter falha), então sem chamada
// recente ela fica 🟡 "quieta", nunca 🔴 por silêncio. O Bot ainda
// entra com a MASTER_KEY, então erro de chamada dele não se separa
// dos testes do dono — o sinal do Bot vem do ping no painel dele.
const SITES_PROJETO = {
  bot: 'https://botmasterpainel.onrender.com/',
  acervo: 'https://painelrobo.onrender.com/',
  manga: 'https://diamante-manga.onrender.com/',
};
const pingCache = new Map(); // id -> { em, resultado } (20s, pra não martelar os sites)

async function pingProjeto(id) {
  const url = SITES_PROJETO[id];
  if (!url) return null;
  const guardado = pingCache.get(id);
  if (guardado && Date.now() - guardado.em < 20000) return guardado.resultado;
  const ini = Date.now();
  let resultado;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const r = await fetch(url, { method: 'GET', redirect: 'manual', signal: ctrl.signal });
    clearTimeout(t);
    if (r.body) { try { await r.body.cancel(); } catch (_) { /* corpo não importa */ } }
    resultado = { ok: r.status < 500, status: r.status, ms: Date.now() - ini };
  } catch (err) {
    resultado = { ok: false, status: 0, ms: Date.now() - ini, erro: String((err && err.message) || err).slice(0, 80) };
  }
  pingCache.set(id, { em: Date.now(), resultado });
  return resultado;
}

function sinalDoCartao(cartao, ping, bat) {
  const chamadas6h = bat ? bat.chamadas6h : 0;
  const erros6h = bat ? bat.erros6h : 0;
  const erros1h = bat ? bat.erros1h : 0;
  const base = { chamadas6h, erros6h, erros1h, pingMs: ping ? ping.ms : null, pingStatus: ping ? ping.status : null };
  if (ping) {
    if (!ping.ok) return { ...base, sinal: 'vermelho', rotulo: '🔴 caído ou sem responder', motivo: 'ping no site falhou' + (ping.status ? ' (HTTP ' + ping.status + ')' : '') + ' em ' + ping.ms + 'ms' };
    if (erros1h >= 3 || (chamadas6h >= 5 && erros6h / chamadas6h >= 0.3)) {
      return { ...base, sinal: 'amarelo', rotulo: '🟡 instável', motivo: 'site de pé (' + ping.ms + 'ms), mas ' + erros6h + ' erro(s) em ' + chamadas6h + ' chamada(s) nas últimas 6h' };
    }
    if (ping.ms > 4000) return { ...base, sinal: 'amarelo', rotulo: '🟡 instável', motivo: 'site respondeu devagar: ' + ping.ms + 'ms' };
    return { ...base, sinal: 'verde', rotulo: '🟢 ok', motivo: 'site respondeu em ' + ping.ms + 'ms' + (chamadas6h ? ' · ' + chamadas6h + ' chamada(s) em 6h, ' + erros6h + ' erro(s)' : '') };
  }
  // Sem site próprio (Supervisora e projetos futuros sem ping): só chamada.
  if (!bat || !chamadas6h) return { ...base, sinal: 'amarelo', rotulo: '🟡 quieta', motivo: 'nenhuma chamada à Casa nas últimas 6h (reserva quieta é normal)' };
  if (!bat.ultimaOk && erros1h >= 1) return { ...base, sinal: 'vermelho', rotulo: '🔴 falhando', motivo: 'última chamada falhou · ' + erros6h + ' erro(s) em ' + chamadas6h + ' nas últimas 6h' };
  if (erros1h >= 3 || (chamadas6h >= 5 && erros6h / chamadas6h >= 0.3)) return { ...base, sinal: 'amarelo', rotulo: '🟡 instável', motivo: erros6h + ' erro(s) em ' + chamadas6h + ' chamada(s) nas últimas 6h' };
  return { ...base, sinal: 'verde', rotulo: '🟢 ok', motivo: chamadas6h + ' chamada(s) em 6h, ' + erros6h + ' erro(s), última ok' };
}

// Painel de sempre + batimento em cada cartão. O painel() original
// continua intacto; isto só acrescenta o campo batimento.
async function painelComBatimento() {
  const [base, batimento] = await Promise.all([painel(), historico.resumoBatimento()]);
  const batPor = new Map((batimento.projetos || []).map((b) => [b.projeto, b]));
  const pings = await Promise.all(base.projetos.map((p) => pingProjeto(p.id)));
  base.projetos.forEach((p, i) => { p.batimento = sinalDoCartao(p, pings[i], batPor.get(p.id)); });
  base.versaoBatimento = 'batimento-projetos-2026-12-28';
  base.batimentoEm = new Date().toISOString();
  base.batimentoFonte = batimento.fonte;
  return base;
}

module.exports = { painel, nomeDaFilha, projetoDaPosicao, inicioDoDiaBahia, slug, CONHECIDOS, painelComBatimento, pingProjeto, sinalDoCartao };
