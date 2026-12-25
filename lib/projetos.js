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

module.exports = { painel, nomeDaFilha, projetoDaPosicao, inicioDoDiaBahia, slug, CONHECIDOS };
