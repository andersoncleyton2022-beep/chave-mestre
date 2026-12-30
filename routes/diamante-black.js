'use strict';

// Diamante Black — Fase 1: portas novas, separadas das portas atuais.
//   POST /diamante-black/conversar   { mensagem }
//   POST /diamante-black/ensinar     { titulo, texto, etiquetas?, nivel? }
//   POST /diamante-black/corrigir    { id?|titulo?, textoCerto?, quando?, faca? }
//   GET  /diamante-black/memoria
//
// A Turquesa liga isto na Casa passando:
//   memoria           -> MemoriaDiamanteBlack com as colecoes do MongoDB
//   verificarChave    -> funcao da Casa: recebe req, devolve
//                        { ok: true, nivel: 'so_pai'|'familia'|'publico', quem }
//                        ou { ok: false }. Sem ela, as portas ficam fechadas.
//   chamarCerebro     -> funcao da Casa que chama o rodizio de cerebros:
//                        recebe { prompt, mensagem } e devolve o texto.
//   personalidadeAtual-> texto inteiro de lib/personalidade.js (sem corte)
//   ligado            -> liga/desliga do modo Diamante Black (padrao: true)

const { montarPrompt } = require('../lib/diamante-black-alma');
const { extrairTexto } = require('../lib/diamante-black-alimentar');

function responder(res, status, corpo) {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    return res.status(status).json(corpo);
  }
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(corpo));
  return undefined;
}

function criarHandlers({ memoria, verificarChave, chamarCerebro, personalidadeAtual = '', ligado = true } = {}) {
  if (!memoria) throw new Error('criarHandlers precisa da memoria do Diamante Black.');

  async function autorizar(req, res) {
    if (!(typeof ligado === 'function' ? ligado() : ligado)) {
      responder(res, 503, { ok: false, erro: 'Modo Diamante Black desligado.' });
      return null;
    }
    if (typeof verificarChave !== 'function') {
      responder(res, 503, { ok: false, erro: 'Porta fechada: a Casa ainda nao ligou a verificacao de chave.' });
      return null;
    }
    let acesso;
    try {
      acesso = await verificarChave(req);
    } catch (erro) {
      responder(res, 500, { ok: false, erro: 'Falhei conferindo a chave: ' + erro.message });
      return null;
    }
    if (!acesso || acesso.ok !== true) {
      responder(res, 401, { ok: false, erro: 'Chave nao aceita nesta porta.' });
      return null;
    }
    return { nivel: acesso.nivel || 'publico', quem: acesso.quem || 'desconhecido' };
  }

  async function conversar(req, res) {
    const acesso = await autorizar(req, res);
    if (!acesso) return;
    const mensagem = req.body && req.body.mensagem;
    if (!mensagem || !String(mensagem).trim()) {
      return responder(res, 400, { ok: false, erro: 'Manda a mensagem primeiro.' });
    }
    try {
      // Busca antes de responder: regras primeiro, depois memorias.
      const regras = await memoria.buscarRegras(mensagem, { nivel: acesso.nivel });
      const memorias = await memoria.buscar(mensagem, { nivel: acesso.nivel });
      // NOVO Fase 3: RAG no conteudo grande e nos dialogos anteriores.
      const pedacos = memoria.buscarPedacos ? await memoria.buscarPedacos(mensagem, { nivel: acesso.nivel }) : [];
      const conversas = memoria.buscarConversas ? await memoria.buscarConversas(mensagem, { nivel: acesso.nivel }) : [];
      // NOVO Fase 3: aprendizado pela conversa, so quando o pai manda
      // explicito (guarda isso/aprende/lembra que/corrige/o certo e).
      // Nada de adivinhar fato no meio do papo.
      let aprendizado = null;
      if (acesso.nivel === 'so_pai') {
        const textoMsg = String(mensagem).trim();
        const ensina = textoMsg.match(/^(?:guarda isso|aprende(?: isso)?|lembra que|anota(?: ai)?)\s*[:,-]?\s+(.+)$/is);
        const corrige = textoMsg.match(/^(?:corrige|correcao|o certo e)\s*[:,-]?\s+(.+)$/is);
        try {
          if (ensina && ensina[1].trim().length >= 8) {
            const nova = await memoria.ensinar({ titulo: ensina[1].trim().slice(0, 80), texto: ensina[1].trim(), fonte: 'oficial, conversa', quemEnsinou: acesso.quem, nivel: 'so_pai' });
            aprendizado = { tipo: 'ensinamento', id: nova._id };
          } else if (corrige && corrige[1].trim().length >= 8) {
            const r = await memoria.corrigir({ textoCerto: corrige[1].trim(), quando: 'o pai corrigir na conversa', faca: corrige[1].trim(), quemCorrigiu: acesso.quem, nivel: 'so_pai' });
            aprendizado = { tipo: 'correcao', regra: r.regra ? r.regra._id : null };
          }
        } catch (erro) { aprendizado = { tipo: 'falhou', erro: erro.message }; }
      }
      const prompt = montarPrompt({ personalidadeAtual, memorias, regras, pedacos, conversas });
      let resposta;
      let cerebro = 'nenhum';
      let cerebroFalhou = null;
      if (typeof chamarCerebro === 'function') {
        try {
          const r = await chamarCerebro({ prompt, mensagem: String(mensagem), memorias, regras, pedacos, conversas, nivel: acesso.nivel });
          if (r && typeof r === 'object') {
            resposta = r.texto || r.text || '';
            cerebro = 'rodizio da Casa' + (r.provider ? ' (' + r.provider + (r.model ? '/' + r.model : '') + ')' : '');
          } else {
            resposta = r;
            cerebro = 'rodizio da Casa';
          }
          if (!String(resposta || '').trim()) throw new Error('o cerebro nao devolveu texto');
        } catch (erro) {
          cerebroFalhou = erro;
          resposta = null;
        }
      }
      if (resposta == null && (memorias.length > 0 || pedacos.length > 0)) {
        // Fallback honesto, ultimo recurso: responde so com o que achou.
        resposta = memorias.map((m) => m.texto).concat(pedacos.map((x) => x.texto)).join('\n');
        cerebro = cerebroFalhou ? 'fallback honesto: cerebro falhou (' + cerebroFalhou.message + '), so memoria guardada' : 'fallback: so memoria guardada, sem cerebro ligado';
      } else if (resposta == null) {
        resposta = 'Isso eu ainda nao sei, pai. Nao achei na minha memoria e nao vou inventar. Quer me ensinar?';
        cerebro = cerebroFalhou ? 'fallback honesto: cerebro falhou (' + cerebroFalhou.message + ') e nao achou na memoria' : 'fallback: nao achou na memoria';
      }
      // Guardar a conversa nunca derruba a resposta ja gerada.
      try {
        await memoria.guardarConversa({
          quem: acesso.quem,
          nivel: acesso.nivel,
          pergunta: String(mensagem),
          resposta: String(resposta),
          memoriasUsadas: memorias.map((m) => m._id),
        });
      } catch (erro) {
        console.error('[diamante-black] nao consegui guardar a conversa:', erro.message);
      }
      return responder(res, 200, {
        ok: true,
        resposta: String(resposta),
        cerebro,
        memorias_usadas: memorias.map((m) => ({ id: m._id, titulo: m.titulo, fonte: m.fonte, data: m.data })),
        pedacos_usados: pedacos.map((x) => ({ id: x._id, titulo: x.titulo, ordem: x.ordem, fonte: x.fonte, data: x.data })),
        conversas_usadas: conversas.length,
        aprendizado,
        regras_usadas: regras.length,
      });
    } catch (erro) {
      return responder(res, 500, { ok: false, erro: 'Falhei aqui dentro: ' + erro.message });
    }
  }

  async function ensinar(req, res) {
    const acesso = await autorizar(req, res);
    if (!acesso) return;
    if (acesso.nivel !== 'so_pai') {
      return responder(res, 403, { ok: false, erro: 'Ensinar o Diamante Black e so o pai, por enquanto.' });
    }
    try {
      const corpo = req.body || {};
      const memoriaNova = await memoria.ensinar({
        titulo: corpo.titulo,
        texto: corpo.texto,
        etiquetas: corpo.etiquetas,
        nivel: corpo.nivel || 'so_pai',
        fonte: corpo.fonte || 'oficial, texto',
        quemEnsinou: acesso.quem,
      });
      return responder(res, 201, {
        ok: true,
        guardado: { id: memoriaNova._id, titulo: memoriaNova.titulo, nivel: memoriaNova.nivel, fonte: memoriaNova.fonte, data: memoriaNova.data },
        recado: 'Guardei. Entendi que: ' + memoriaNova.texto,
      });
    } catch (erro) {
      return responder(res, 400, { ok: false, erro: erro.message });
    }
  }

  async function corrigir(req, res) {
    const acesso = await autorizar(req, res);
    if (!acesso) return;
    if (acesso.nivel !== 'so_pai') {
      return responder(res, 403, { ok: false, erro: 'Corrigir o Diamante Black e so o pai, por enquanto.' });
    }
    try {
      const corpo = req.body || {};
      const resultado = await memoria.corrigir({
        id: corpo.id,
        titulo: corpo.titulo,
        textoCerto: corpo.textoCerto,
        quando: corpo.quando,
        faca: corpo.faca,
        exemploErrado: corpo.exemploErrado,
        nivel: corpo.nivel || 'so_pai',
        quemCorrigiu: acesso.quem,
      });
      return responder(res, 200, {
        ok: true,
        memoria_nova: resultado.memoria ? { id: resultado.memoria._id, versao: resultado.memoria.versao } : null,
        regra_criada: resultado.regra ? resultado.regra._id : null,
        recado: 'Corrigido e guardado. A versao velha ficou aposentada, da para desfazer.',
      });
    } catch (erro) {
      return responder(res, 400, { ok: false, erro: erro.message });
    }
  }

  async function listarMemoria(req, res) {
    const acesso = await autorizar(req, res);
    if (!acesso) return;
    try {
      const lista = await memoria.listar({ nivel: acesso.nivel, resumida: true });
      return responder(res, 200, {
        ok: true,
        total: lista.length,
        memorias: lista.map((m) => ({
          id: m._id, titulo: m.titulo, texto: m.texto, nivel: m.nivel,
          fonte: m.fonte, data: m.data, versao: m.versao, etiquetas: m.etiquetas,
        })),
      });
    } catch (erro) {
      return responder(res, 500, { ok: false, erro: 'Falhei aqui dentro: ' + erro.message });
    }
  }

  // NOVO Fase 3: alimentar PDF/TXT/textao de uma vez.
  async function alimentar(req, res) {
    const acesso = await autorizar(req, res);
    if (!acesso) return;
    if (acesso.nivel !== 'so_pai') return responder(res, 403, { ok: false, erro: 'Alimentar o Diamante Black e so o pai.' });
    try {
      const corpo = req.body || {};
      const extraido = extrairTexto({ nome: corpo.nome, tipo: corpo.tipo, texto: corpo.texto, base64: corpo.base64 });
      const etiquetas = Array.isArray(corpo.etiquetas) ? corpo.etiquetas
        : String(corpo.etiquetas || '').split(',').map((x) => x.trim()).filter(Boolean);
      const resultado = await memoria.alimentar({
        titulo: corpo.titulo || corpo.nome || 'Conteudo do pai',
        texto: extraido.texto,
        fonte: corpo.fonte || ('oficial, ' + (corpo.nome || extraido.formato)),
        formato: extraido.formato,
        nivel: corpo.nivel || 'so_pai',
        etiquetas,
        quemEnsinou: acesso.quem,
      });
      return responder(res, 201, {
        ok: true,
        documento: { id: resultado.documento._id, titulo: resultado.documento.titulo, fonte: resultado.documento.fonte, formato: resultado.documento.formato, caracteres: resultado.documento.caracteres, pedacos: resultado.pedacos, nivel: resultado.documento.nivel, data: resultado.documento.data },
        recado: 'Guardei ' + resultado.pedacos + ' pedacos de "' + resultado.documento.titulo + '" no MongoDB. Agora pergunta de outro jeito que eu busco.',
      });
    } catch (erro) { return responder(res, 400, { ok: false, erro: erro.message }); }
  }

  async function listarDocumentos(req, res) {
    const acesso = await autorizar(req, res);
    if (!acesso) return;
    try {
      const lista = memoria.listarDocumentos ? await memoria.listarDocumentos({ nivel: acesso.nivel }) : [];
      return responder(res, 200, { ok: true, total: lista.length, documentos: lista.map((d) => ({
        id: d._id, titulo: d.titulo, fonte: d.fonte, formato: d.formato, nivel: d.nivel,
        caracteres: d.caracteres, pedacos: d.total_pedacos, data: d.data, etiquetas: d.etiquetas,
      })) });
    } catch (erro) { return responder(res, 500, { ok: false, erro: 'Falhei aqui dentro: ' + erro.message }); }
  }

  return { conversar, ensinar, corrigir, listarMemoria, alimentar, listarDocumentos };
}

// Liga os handlers num router do Express da Casa, so acrescentando:
//   const { montarRotas } = require('./routes/diamante-black');
//   montarRotas(app, { memoria, verificarChave, chamarCerebro, personalidadeAtual });
function montarRotas(app, opcoes) {
  const handlers = criarHandlers(opcoes);
  app.post('/diamante-black/conversar', handlers.conversar);
  app.post('/diamante-black/ensinar', handlers.ensinar);
  app.post('/diamante-black/corrigir', handlers.corrigir);
  app.get('/diamante-black/memoria', handlers.listarMemoria);
  app.post('/diamante-black/alimentar', handlers.alimentar);
  app.get('/diamante-black/documentos', handlers.listarDocumentos);
  return handlers;
}

module.exports = { criarHandlers, montarRotas };
