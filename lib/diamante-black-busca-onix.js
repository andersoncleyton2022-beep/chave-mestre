'use strict';
// NOVO (30/12/2026, aprovado pelo dono): busca conjunta nos dois
// armarios. A Casa da Turquesa continua buscando no Mongo dela e,
// se ligado, pergunta tambem a casa do Onix (POST /buscar com a
// chave de ligacao). Nada e apagado nem copiado: o pedaco do Onix
// entra na resposta com origem marcada. Se o Onix nao responder,
// a busca da Casa segue e a falha vai dita, nunca fingida.
//
// Variaveis no Render da Casa (chave-mestre), uma por vez:
//   ONIX_CASA_URL        endereco da casa do Onix, sem caminho
//   LIGACAO_TURQUESA_KEY mesmo valor gerado no Render do Onix
//   BUSCA_ONIX_LIGADA    sim liga; qualquer outra coisa desliga
//   BUSCA_ONIX_TETO_MS   teto da busca em ms (opcional; sem ela
//                        vale 5000; pra voltar ao teto antigo,
//                        20000; invalida/fora da faixa volta 5000)
// Valor de chave nunca em codigo, TXT, log ou resposta.
//
// NOVO (02/01/2027, pode do pai): teto da busca conjunta de 20s
// pra 5s. No log real a conjunta estourou 20083ms e voltou vazia
// (estado falhou, zero pedacos): esperava 20s pra receber nada,
// segurando o preparo em paralelo e fazendo o lado do Onix
// desistir ("travei"). A casa dele concentra WhatsApp + varredura
// + Mongo pool 3; com ela livre a busca responde em <1s. Baixar o
// teto quase nao perde conteudo e devolve ate 15s por resposta.

function normalizarUrl(valor) {
  let url = String(valor || '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  return url.replace(/\/+$/, '').replace(/\/(buscar|health|estado|documentos)$/i, '');
}

// Teto da busca conjunta: padrao 5000ms, ajustavel por
// BUSCA_ONIX_TETO_MS no Render (faixa segura 500-60000). Sem
// variavel, invalida ou fora da faixa: volta ao padrao, sem
// quebrar. timeoutMs explicito de quem chama (teste/interno)
// vence a variavel.
const TETO_BUSCA_ONIX_PADRAO_MS = 5000;
function resolverTetoMs(env = process.env, timeoutMs = null) {
  const explicito = Number(timeoutMs);
  if (timeoutMs != null && Number.isFinite(explicito) && explicito > 0 && explicito <= 60000) return Math.round(explicito);
  const daVariavel = Number(String((env && env.BUSCA_ONIX_TETO_MS) || '').trim());
  if (Number.isFinite(daVariavel) && daVariavel >= 500 && daVariavel <= 60000) return Math.round(daVariavel);
  return TETO_BUSCA_ONIX_PADRAO_MS;
}

function configuracao(env = process.env) {
  const ligadaBruta = String(env.BUSCA_ONIX_LIGADA || '').trim().toLowerCase();
  return {
    ligada: ['sim', 'true', '1', 'ligada', 'on'].includes(ligadaBruta),
    url: normalizarUrl(env.ONIX_CASA_URL),
    temChave: Boolean(String(env.LIGACAO_TURQUESA_KEY || '').trim()),
    tetoMs: resolverTetoMs(env),
  };
}

// Busca no armario do Onix. Nunca lanca: devolve estado honesto
// { estado: 'desligada'|'sem-configuracao'|'ok'|'falhou', ... }.
async function buscarNoOnix(pergunta, { nivel = 'so_pai', limite = 6, env = process.env, fetchFn = globalThis.fetch, timeoutMs = null } = {}) {
  const cfg = configuracao(env);
  const tetoMs = resolverTetoMs(env, timeoutMs);
  if (!cfg.ligada) return { estado: 'desligada', pedacos: [], regras: [], teto_ms: tetoMs };
  if (!cfg.url || !cfg.temChave) {
    return { estado: 'sem-configuracao', pedacos: [], regras: [], teto_ms: tetoMs,
      erro: 'Busca no Onix ligada, mas falta ' + (!cfg.url ? 'ONIX_CASA_URL' : 'LIGACAO_TURQUESA_KEY') + ' no Render da Casa.' };
  }
  if (typeof fetchFn !== 'function') {
    return { estado: 'falhou', pedacos: [], regras: [], teto_ms: tetoMs, erro: 'fetch nao disponivel nesta Casa.' };
  }
  const controle = typeof AbortController === 'function' ? new AbortController() : null;
  const relogio = controle ? setTimeout(() => controle.abort(), tetoMs) : null;
  try {
    const resposta = await fetchFn(cfg.url + '/buscar', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-onix-key': String(env.LIGACAO_TURQUESA_KEY).trim(),
        // NOVO (30/12/2026, item 4): nivel tambem no cabecalho, alem
        // do campo nivel no corpo. Quem chama atras da Chave Mestra
        // ou da chave-filha do Diamante Black e o pai (so_pai).
        'x-diamante-nivel': nivel,
      },
      body: JSON.stringify({ pergunta: String(pergunta || ''), nivel, limite }),
      signal: controle ? controle.signal : undefined,
    });
    const dados = await resposta.json().catch(() => null);
    if (!resposta.ok) {
      return { estado: 'falhou', pedacos: [], regras: [], teto_ms: tetoMs,
        erro: 'Casa do Onix respondeu ' + resposta.status + (dados && dados.erro ? ': ' + dados.erro : '') + '.' };
    }
    const achados = dados && Array.isArray(dados.achados) ? dados.achados : [];
    const pedacos = achados.map((a, i) => ({
      _id: 'onix:' + String(a.titulo || 'sem-titulo') + '#' + (a.ordem != null ? a.ordem : i),
      titulo: a.titulo || 'Conteudo do Onix',
      texto: String(a.trecho || ''),
      ordem: a.ordem != null ? a.ordem : i,
      fonte: 'casa do Onix (segundo armario)',
      nivel: a.nivel || 'so_pai',
      data: a.data || null,
      casa_origem: 'onix',
    })).filter((p) => p.texto.trim());
    const regrasBrutas = dados && Array.isArray(dados.regras) ? dados.regras : [];
    const regras = regrasBrutas.map((r) => ({
      quando: r.quando || ('aparecer o erro: ' + (r.errado || '')),
      faca: r.faca || r.certo || '',
      data: r.data || null,
      nivel: r.nivel || 'so_pai',
      casa_origem: 'onix',
    })).filter((r) => r.faca);
    return { estado: 'ok', pedacos, regras, teto_ms: tetoMs };
  } catch (erro) {
    // Timeout continua estado 'falhou' (compatibilidade), com
    // motivo 'timeout' pra log contar quantas vezes volta vazia
    // por teto, sem fingir conteudo.
    const foiTimeout = Boolean(erro && erro.name === 'AbortError');
    const motivo = foiTimeout
      ? 'casa do Onix nao respondeu no tempo (pode estar dormindo no Render gratis)'
      : 'nao consegui falar com a casa do Onix: ' + (erro && erro.message ? erro.message : erro);
    return { estado: 'falhou', motivo: foiTimeout ? 'timeout' : 'erro', pedacos: [], regras: [], teto_ms: tetoMs, erro: motivo + '.' };
  } finally {
    if (relogio) clearTimeout(relogio);
  }
}

// NOVO (30/12/2026): inventario do armario do Onix pra contagem
// de livros/documentos. GET /documentos com a chave de ligacao e
// o nivel (campo query + cabecalho). Nunca lanca: estado honesto.
async function listarDocumentosNoOnix({ nivel = 'so_pai', env = process.env, fetchFn = globalThis.fetch, timeoutMs = 20000 } = {}) {
  const cfg = configuracao(env);
  if (!cfg.ligada) return { estado: 'desligada', documentos: [] };
  if (!cfg.url || !cfg.temChave) return { estado: 'sem-configuracao', documentos: [], erro: 'Falta ONIX_CASA_URL ou LIGACAO_TURQUESA_KEY no Render da Casa.' };
  if (typeof fetchFn !== 'function') return { estado: 'falhou', documentos: [], erro: 'fetch nao disponivel nesta Casa.' };
  const controle = typeof AbortController === 'function' ? new AbortController() : null;
  const relogio = controle ? setTimeout(() => controle.abort(), timeoutMs) : null;
  try {
    const resposta = await fetchFn(cfg.url + '/documentos?nivel=' + encodeURIComponent(nivel), {
      method: 'GET',
      headers: { 'x-onix-key': String(env.LIGACAO_TURQUESA_KEY).trim(), 'x-diamante-nivel': nivel },
      signal: controle ? controle.signal : undefined,
    });
    const dados = await resposta.json().catch(() => null);
    if (!resposta.ok) return { estado: 'falhou', documentos: [], erro: 'Casa do Onix respondeu ' + resposta.status + (dados && dados.erro ? ': ' + dados.erro : '') + '.' };
    const lista = dados && Array.isArray(dados.documentos) ? dados.documentos : (Array.isArray(dados) ? dados : []);
    return { estado: 'ok', documentos: lista.map((d) => ({
      titulo: d.titulo || 'sem titulo', formato: d.formato || '', nivel: d.nivel || 'so_pai',
      pedacos: d.pedacos != null ? d.pedacos : (d.quantidade_pedacos != null ? d.quantidade_pedacos : null),
      etiquetas: Array.isArray(d.etiquetas) ? d.etiquetas : [], casa_origem: 'onix',
    })) };
  } catch (erro) {
    return { estado: 'falhou', documentos: [], erro: 'nao consegui listar documentos do Onix: ' + (erro && erro.message ? erro.message : erro) + '.' };
  } finally { if (relogio) clearTimeout(relogio); }
}

module.exports = { buscarNoOnix, listarDocumentosNoOnix, configuracao, normalizarUrl, resolverTetoMs, TETO_BUSCA_ONIX_PADRAO_MS };
