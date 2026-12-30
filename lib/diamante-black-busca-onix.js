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
// Valor de chave nunca em codigo, TXT, log ou resposta.

function normalizarUrl(valor) {
  let url = String(valor || '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  return url.replace(/\/+$/, '').replace(/\/(buscar|health|estado|documentos)$/i, '');
}

function configuracao(env = process.env) {
  const ligadaBruta = String(env.BUSCA_ONIX_LIGADA || '').trim().toLowerCase();
  return {
    ligada: ['sim', 'true', '1', 'ligada', 'on'].includes(ligadaBruta),
    url: normalizarUrl(env.ONIX_CASA_URL),
    temChave: Boolean(String(env.LIGACAO_TURQUESA_KEY || '').trim()),
  };
}

// Busca no armario do Onix. Nunca lanca: devolve estado honesto
// { estado: 'desligada'|'sem-configuracao'|'ok'|'falhou', ... }.
async function buscarNoOnix(pergunta, { nivel = 'so_pai', limite = 6, env = process.env, fetchFn = globalThis.fetch, timeoutMs = 20000 } = {}) {
  const cfg = configuracao(env);
  if (!cfg.ligada) return { estado: 'desligada', pedacos: [], regras: [] };
  if (!cfg.url || !cfg.temChave) {
    return { estado: 'sem-configuracao', pedacos: [], regras: [],
      erro: 'Busca no Onix ligada, mas falta ' + (!cfg.url ? 'ONIX_CASA_URL' : 'LIGACAO_TURQUESA_KEY') + ' no Render da Casa.' };
  }
  if (typeof fetchFn !== 'function') {
    return { estado: 'falhou', pedacos: [], regras: [], erro: 'fetch nao disponivel nesta Casa.' };
  }
  const controle = typeof AbortController === 'function' ? new AbortController() : null;
  const relogio = controle ? setTimeout(() => controle.abort(), timeoutMs) : null;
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
      return { estado: 'falhou', pedacos: [], regras: [],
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
    return { estado: 'ok', pedacos, regras };
  } catch (erro) {
    const motivo = erro && erro.name === 'AbortError'
      ? 'casa do Onix nao respondeu no tempo (pode estar dormindo no Render gratis)'
      : 'nao consegui falar com a casa do Onix: ' + (erro && erro.message ? erro.message : erro);
    return { estado: 'falhou', pedacos: [], regras: [], erro: motivo + '.' };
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

module.exports = { buscarNoOnix, listarDocumentosNoOnix, configuracao, normalizarUrl };
