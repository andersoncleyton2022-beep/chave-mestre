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
// NOVO (01/01/2027): organizador de clima da alma (arquivo novo, ponte).
// So da pista de tom; nenhum traco sai. Nasce desligado: ALMA_CLIMA=sim liga.
const { analisarClima } = require('../lib/diamante-black-alma-clima');
// NOVO (02/01/2027, pode do pai): preparo em paralelo (arquivo novo,
// ponte). Buscas independentes juntas; prompt e alma iguais.
// PREPARO_PARALELO=nao no Render volta pra fila antiga.
const { prepararBuscas, medirEtapa } = require('../lib/diamante-black-preparo');
const { extrairTexto, extrairTextoDeBuffer, TETOS_ALIMENTAR } = require('../lib/diamante-black-alimentar');
// NOVO (30/12/2026): envio em fatias para disco temporario.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
// NOVO (30/12/2026): poderes pesquisa internet + visao foto.
const { pesquisarNaInternet, normalizarFoto, normalizarAudio, normalizarVideo } = require('../lib/diamante-black-poderes'); // NOVO 31/12: ouvido + video/foto 3 juntos

function responder(res, status, corpo) {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    return res.status(status).json(corpo);
  }
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(corpo));
  return undefined;
}

function criarHandlers({ memoria, verificarChave, chamarCerebro, personalidadeAtual = '', ligado = true, buscarOnix = null, listarDocumentosOnix = null, buscarInternet = null } = {}) { // NOVO 30/12: busca conjunta + inventario Onix + pesquisa internet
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
    // NOVO (01/01/2027): relogio desde a entrada da rota. No lado do
    // Onix, busca 14,2s + cerebro 29s = 43,2s, mas o total foi
    // 134,4s: ~91s somem fora das medidas. Aqui a Casa mede a rota
    // inteira e separa preparo/cerebro/resto pra enxergar onde some.
    const inicioRota = Date.now();
    const acesso = await autorizar(req, res);
    if (!acesso) return;
    // NOVO (30/12/2026): foto anexada entra na conversa (visao).
    const foto = normalizarFoto(req.body);
    // NOVO (31/12/2026, ouvido dos 3 juntos): campo audio com audio
    // de verdade entra junto; audio_recebido so vira true se o
    // cerebro multimodal ouvir e responder de verdade (abaixo).
    const audio = normalizarAudio(req.body);
    const audioVeioInvalido = Boolean(req.body && req.body.audio) && !audio.length;
    // NOVO (31/12/2026, video/foto dos 3 juntos): campo video ou
    // video_url do YouTube entra junto; video_recebido so vira
    // true se o cerebro multimodal assistir e responder de verdade.
    const video = normalizarVideo(req.body);
    const videoVeioInvalido = Boolean(req.body && (req.body.video || req.body.video_url)) && !video.length;
    const fotoVeioInvalida = Boolean(req.body && (req.body.foto || req.body.imagem)) && !foto.length;
    const mensagem = (req.body && req.body.mensagem) || (video.length ? 'Assiste esse video e responde o que acontece nele, de verdade, sem inventar.' : (audio.length ? 'Ouve esse audio e responde ao que foi falado, de verdade, sem inventar.' : (foto.length ? 'O que voce ve nessa foto? Descreve de verdade, sem inventar.' : '')));
    if (!mensagem || !String(mensagem).trim()) {
      return responder(res, 400, { ok: false, audio_recebido: false, video_recebido: false, foto_recebida: false, erro: 'Manda a mensagem, uma foto, um audio ou um video primeiro.' });
    }
    try {
      // NOVO (02/01/2027): preparo em paralelo — regras, memorias,
      // pedacos (RAG), busca conjunta do Onix e conversas disparam
      // juntos (lib/diamante-black-preparo.js). O que volta e o
      // mesmo de antes, na mesma ordem; so muda quando cada busca
      // roda. Falha de uma nao derruba as outras nem a resposta.
      const preparo = await prepararBuscas({ memoria, buscarOnix, mensagem, nivel: acesso.nivel });
      const regras = preparo.regras;
      const memorias = preparo.memorias;
      const pedacosCasa = preparo.pedacosCasa;
      const pedacosOnix = preparo.pedacosOnix;
      const buscaConjunta = preparo.buscaConjunta;
      const temposPreparo = preparo.tempos;
      const falhasPreparo = preparo.falhas;
      // NOVO (30/12/2026, passo 3 do Onix): trechos que o chat da
      // casa do Onix manda junto (contexto_onix) entram como pedaco
      // com origem onix, teto 6 trechos de 2000 caracteres. A Casa
      // continua buscando sozinha tambem; duplicado sai no filtro.
      const contextoBruto = (req.body && (req.body.contexto_onix || req.body.contexto)) || [];
      const pedacosContexto = (Array.isArray(contextoBruto) ? contextoBruto : []).slice(0, 6).map((c, i) => ({
        _id: 'onix-contexto:' + i, titulo: (c && c.titulo) || 'Conteudo do Onix',
        texto: String((c && (c.trecho || c.texto)) || '').slice(0, 2000),
        ordem: c && c.ordem != null ? c.ordem : i, fonte: 'casa do Onix (contexto do chat)',
        nivel: (c && c.nivel) || acesso.nivel, data: (c && c.data) || null, casa_origem: 'onix',
      })).filter((p) => p.texto.trim());
      const vistos = new Set();
      const pedacos = pedacosCasa.map((x) => ({ ...x, casa_origem: x.casa_origem || 'turquesa' })).concat(pedacosOnix, pedacosContexto)
        .filter((x) => { const chave = String(x.texto || '').trim().toLowerCase(); if (!chave || vistos.has(chave)) return false; vistos.add(chave); return true; });
      const conversas = preparo.conversas; // NOVO (02/01/2027): veio do preparo em paralelo
      // NOVO Fase 3: aprendizado pela conversa, so quando o pai manda
      // explicito (guarda isso/aprende/lembra que/corrige/o certo e).
      // Nada de adivinhar fato no meio do papo.
      let aprendizado = null;
      // Aprendizado fica sequencial depois das buscas, como antes:
      // e escrita (ensinar/corrigir), nao entra na corrida das
      // leituras pra nao mudar o que a busca enxerga.
      const inicioAprendizado = Date.now();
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
      temposPreparo.aprendizado_ms = Date.now() - inicioAprendizado;
      // NOVO (30/12/2026): contagem de livros/documentos. Antes ele
      // nao sabia contar: busca por palavra nao acha inventario.
      // Pergunta de contagem busca as fichas dos dois armarios e
      // injeta o numero real no prompt, sem inventar.
      let inventario = null;
      // NOVO (30/12/2026, ordem do dono): os dois armarios como um
      // so na visao dele. Contagem responde direto do inventario
      // conjunto, sem depender do cerebro obedecer a ficha.
      let respostaDiretaInventario = null;
      const perguntaNorm = String(mensagem).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (/(quantos|quantas|quanto|quais|lista|listar).*(livro|documento|conteudo|arquivo)|(livro|documento).*(voce tem|tu tem|guardado|armario|deu|estudar)/.test(perguntaNorm)) {
        const ehLivro = (d) => /pdf|epub/i.test(String(d.formato || '')) || (d.etiquetas || []).some((e) => /livro/i.test(String(e)));
        // NOVO (30/12/2026): documento de regras nao e livro, mesmo
        // em PDF. Etiqueta explicita "livro" vence (titulo literario
        // com "regras" continua livro se o pai etiquetou livro).
        const ehLivroCerto = (d) => {
          const etiquetas = (d.etiquetas || []).map((e) => String(e).toLowerCase());
          if (etiquetas.some((e) => e === 'livro' || e === 'livros')) return true;
          const alvo = (String(d.titulo || '') + ' ' + String(d.fonte || '') + ' ' + etiquetas.join(' '))
            .toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
          if (/\bregras?\b|detalhe dos projetos/.test(alvo)) return false;
          return ehLivro(d);
        };
        // NOVO (02/01/2027): fichas dos dois armarios em paralelo,
        // medidas como etapa do preparo. Falha de um lado nao
        // derruba o outro; estado honesto igual a antes.
        const [docsCasa, docsOnixInfo] = await Promise.all([
          medirEtapa('inventario_casa', temposPreparo, falhasPreparo, [], () => (memoria.listarDocumentos ? memoria.listarDocumentos({ nivel: acesso.nivel, limite: 200 }) : [])),
          medirEtapa('inventario_onix', temposPreparo, falhasPreparo, { documentos: [], estado: 'falhou' }, async () => {
            if (typeof listarDocumentosOnix !== 'function') return { documentos: [], estado: 'desligada' };
            const r = await listarDocumentosOnix({ nivel: acesso.nivel });
            return { documentos: (r && r.documentos) || [], estado: (r && r.estado) || 'falhou' };
          }),
        ]);
        const docsOnix = docsOnixInfo.documentos; const estadoOnixDocs = docsOnixInfo.estado;
        const fichasBrutas = docsCasa.map((d) => ({ titulo: d.titulo, formato: d.formato || '', fonte: d.fonte || '', etiquetas: d.etiquetas || [], casa_origem: 'turquesa', livro: ehLivroCerto(d) }))
          .concat(docsOnix.map((d) => ({ titulo: d.titulo, formato: d.formato || '', fonte: d.fonte || '', etiquetas: d.etiquetas || [], casa_origem: 'onix', livro: ehLivroCerto(d) })));
        // NOVO (30/12/2026): um so na visao dele — mesmo titulo nos
        // dois armarios conta uma vez, com as duas origens anotadas.
        const porTitulo = new Map();
        for (const f of fichasBrutas) {
          const chaveTitulo = String(f.titulo || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
          const ja = porTitulo.get(chaveTitulo);
          if (ja) { if (!ja.origens.includes(f.casa_origem)) ja.origens.push(f.casa_origem); ja.livro = ja.livro || f.livro; }
          else porTitulo.set(chaveTitulo, { ...f, origens: [f.casa_origem] });
        }
        const fichas = Array.from(porTitulo.values());
        inventario = { documentos_total: fichas.length, livros_total: fichas.filter((f) => f.livro).length,
          casa_turquesa: docsCasa.length, casa_onix: docsOnix.length, estado_onix: estadoOnixDocs, fichas,
          livros_turquesa: fichas.filter((f) => f.livro && f.origens.includes('turquesa')).length,
          livros_onix: fichas.filter((f) => f.livro && f.origens.includes('onix')).length,
          origem: 'inventario_conjunto' };
        // NOVO (30/12/2026): resposta direta da contagem, curta e
        // com os nomes reais. Cerebro nao e chamado pra contar.
        const pedeLivro = /livro/.test(perguntaNorm);
        const escolhidos = pedeLivro ? fichas.filter((f) => f.livro) : fichas;
        const numeros = ['Nenhum', 'Um', 'Dois', 'Três', 'Quatro', 'Cinco', 'Seis', 'Sete', 'Oito', 'Nove', 'Dez'];
        const totalEscolhidos = escolhidos.length;
        const rotulo = pedeLivro ? (totalEscolhidos === 1 ? 'livro' : 'livros') : (totalEscolhidos === 1 ? 'documento' : 'documentos');
        const quemChama = acesso.nivel === 'so_pai' ? ', pai' : '';
        respostaDiretaInventario = (numeros[totalEscolhidos] || String(totalEscolhidos)) + ' ' + rotulo + quemChama +
          (totalEscolhidos ? ': ' + escolhidos.map((f) => f.titulo).join(', ') + '.' : '.') +
          (estadoOnixDocs !== 'ok' ? ' Aviso honesto: o outro armario nao respondeu agora (' + estadoOnixDocs + '), contei so o que deu pra enxergar.' : '');
        memorias.push({ _id: 'inventario', titulo: 'Inventario dos armarios', fonte: 'contagem real dos documentos',
          data: new Date().toISOString().slice(0, 10), nivel: acesso.nivel,
          texto: 'Contagem real agora: ' + inventario.livros_total + ' livro(s) e ' + inventario.documentos_total +
            ' documento(s) no total (' + inventario.casa_turquesa + ' no armario da Turquesa, ' + inventario.casa_onix +
            ' no armario do Onix' + (estadoOnixDocs !== 'ok' ? ', inventario do Onix ' + estadoOnixDocs + ' — avisa se faltar' : '') +
            '). Titulos: ' + (fichas.map((f) => f.titulo + ' (' + (f.casa_origem === 'onix' ? 'Onix' : 'Turquesa') + ')').join('; ') || 'nenhum') + '.' });
      }
      // NOVO (30/12/2026): pesquisa na internet pelas chaves de
      // busca da Casa, so quando pede/fato de agora. Fonte real
      // entra como memoria da conversa; sem resultado, honesto.
      let pesquisa = { estado: 'nao-pedida', fontes: [] };
      if (!respostaDiretaInventario && typeof buscarInternet === 'function') {
        // Pesquisa fica sequencial: so roda se nao for contagem
        // direta (dependencia real). Medida como etapa do preparo.
        pesquisa = await medirEtapa('pesquisa', temposPreparo, falhasPreparo, { estado: 'falhou', fontes: [] }, () => pesquisarNaInternet(mensagem, { buscar: buscarInternet }));
        if (pesquisa.estado === 'ok' && pesquisa.fontes.length) {
          memorias.push({ _id: 'pesquisa-internet', titulo: 'Pesquisa na internet agora', fonte: 'busca da Casa (' + (pesquisa.alias || 'busca') + ')',
            data: new Date().toISOString().slice(0, 10), nivel: acesso.nivel,
            texto: 'Resultado real da pesquisa na internet sobre "' + pesquisa.consulta + '". Responde usando SO isto pro fato de agora, citando 2 ou 3 fontes com titulo e link exatamente como vieram, sem inventar fato nem fonte. ' +
              (pesquisa.resposta_busca ? 'Resumo da busca: ' + pesquisa.resposta_busca + ' ' : '') +
              'Fontes: ' + pesquisa.fontes.map((f) => f.titulo + ' — ' + f.url + (f.trecho ? ' (' + f.trecho + ')' : '')).join(' | ') });
        } else if (pesquisa.estado !== 'nao-pedida') {
          memorias.push({ _id: 'pesquisa-internet', titulo: 'Pesquisa na internet agora', fonte: 'busca da Casa',
            data: new Date().toISOString().slice(0, 10), nivel: acesso.nivel,
            texto: 'Pesquisei na internet agora e nao achei resultado confiavel (' + pesquisa.estado + '). Diz isso honesto, sem inventar fato nem fonte.' });
        }
      }
      // NOVO (30/12/2026): historico curto do chat cliente, teto 10.
      const historicoBruto = (req.body && req.body.historico) || [];
      const historico = (Array.isArray(historicoBruto) ? historicoBruto : []).slice(-10)
        .map((h) => ({ pergunta: String((h && (h.pergunta || h.usuario)) || '').slice(0, 1000), resposta: String((h && (h.resposta || h.diamante)) || '').slice(0, 1000) }))
        .filter((h) => h.pergunta || h.resposta);
      const prompt = montarPrompt({ personalidadeAtual, memorias, regras, pedacos, conversas: historico.concat(conversas), mensagem, nivel: acesso.nivel });
      const preparoMs = Date.now() - inicioRota;
      // NOVO (01/01/2027): log do clima so com nomes/numeros, nunca
      // o texto da pessoa. Serve pra conferir o organizador no ar.
      let climaLigadoLog = false;
      try { const c = analisarClima({ mensagem, nivel: acesso.nivel }); climaLigadoLog = c.ligado; console.log('[diamante-black][clima]', JSON.stringify({ nivel: acesso.nivel, ligado: c.ligado, climas: c.climas, acesos: c.acesos, quietos: c.quietos, bloco: c.tamanho, prompt: prompt.length })); } catch (e) { /* log nunca trava resposta */ }
      const inicioCerebro = Date.now();
      let resposta;
      let cerebro = 'nenhum';
      let audioOuvido = false; // NOVO 31/12: so true com resposta real do cerebro ouvindo
      let videoAssistido = false; let fotoVista = false; // NOVO 31/12: idem video/foto
      let cerebroFalhou = null;
      // NOVO (30/12/2026): contagem direta nao chama o cerebro.
      if (respostaDiretaInventario) {
        resposta = respostaDiretaInventario;
        cerebro = 'inventario_conjunto (contagem direta dos dois armarios, sem cerebro)';
      } else if (typeof chamarCerebro === 'function') {
        try {
          const midias = foto.concat(audio, video); // NOVO 31/12: video junto
          const avisoVideo = video.length ? '\n\nVIDEO ANEXADO: a pessoa mandou um video junto e voce CONSEGUE assistir. Assiste de verdade e responde no formato pedido na mensagem, sem inventar o que nao viu.' + (video[0].so_capa ? ' ATENCAO: veio SO A CAPA do video, nao o video inteiro: diz so o que a capa mostra, sem fingir que assistiu.' : '') + (video[0].parcial ? ' ATENCAO: veio so um TRECHO do video: diz so o que o trecho mostra.' : '') + (video[0].legenda ? ' Legenda que veio junto: ' + video[0].legenda : '') + (video[0].duracao_segundos ? ' Duracao: ' + video[0].duracao_segundos + 's.' : '') : '';
          const r = await chamarCerebro({ prompt: prompt + (foto.length ? '\n\nFOTO ANEXADA: a pessoa mandou uma foto junto e voce CONSEGUE enxergar. Responde sobre o que esta na foto de verdade, sem inventar.' : '') + (audio.length ? '\n\nAUDIO ANEXADO: a pessoa mandou um audio junto e voce CONSEGUE ouvir. Ouve de verdade e responde ao que foi falado no audio, sem inventar o que nao ouviu.' : '') + avisoVideo, mensagem: String(mensagem), memorias, regras, pedacos, conversas, nivel: acesso.nivel, midias: midias.length ? midias : undefined, timeoutMs: video.length ? 35000 : ((audio.length || foto.length) ? 20000 : undefined) });
          if (r && typeof r === 'object') {
            resposta = r.texto || r.text || '';
            cerebro = 'rodizio da Casa' + (r.provider ? ' (' + r.provider + (r.model ? '/' + r.model : '') + ')' : '');
          } else {
            resposta = r;
            cerebro = 'rodizio da Casa';
          }
          if (!String(resposta || '').trim()) throw new Error('o cerebro nao devolveu texto');
          if (audio.length) audioOuvido = true; // NOVO 31/12: ouviu de verdade
          if (video.length) videoAssistido = true; // NOVO 31/12: assistiu de verdade
          if (foto.length) fotoVista = true; // NOVO 31/12: viu de verdade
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
      const cerebroMs = Date.now() - inicioCerebro;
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
      // NOVO (01/01/2027): tempo da rota inteira no log, so numeros/
      // nomes. resto_ms = total - preparo - cerebro (guardar, fallback,
      // logs). Comparar com o total do lado do Onix separa onde o
      // tempo some: dentro da Casa ou fora dela (fila/envio/WhatsApp).
      // NOVO (02/01/2027): tempos por etapa do preparo (regras_ms,
      // memorias_ms, pedacos_ms, conjunta_ms, conversas_ms e, quando
      // houver, aprendizado/inventario/pesquisa) + nomes das etapas
      // que falharam. So numeros/nomes, nunca texto da pessoa.
      // NOVO (02/01/2027, teto 5s): estado da conjunta no log
      // (ok/falhou/timeout/desligada/sem-configuracao) + quantos
      // pedacos/regras voltaram, pra contar quantas vezes ela volta
      // vazia sem chutar pelo tempo.
      try { const totalMs = Date.now() - inicioRota; console.log('[diamante-black][tempo]', JSON.stringify({ nivel: acesso.nivel, clima_ligado: climaLigadoLog, preparo_ms: preparoMs, ...temposPreparo, conjunta_estado: (buscaConjunta && buscaConjunta.motivo === 'timeout') ? 'timeout' : ((buscaConjunta && buscaConjunta.estado) || 'falhou'), conjunta_pedacos: (buscaConjunta && buscaConjunta.pedacos_onix) || 0, conjunta_regras: (buscaConjunta && buscaConjunta.regras_onix) || 0, preparo_falhas: falhasPreparo.map((f) => f.etapa), cerebro_ms: cerebroMs, resto_ms: totalMs - preparoMs - cerebroMs, total_ms: totalMs, prompt: prompt.length, cerebro })); } catch (e) { /* log nunca trava resposta */ }
      return responder(res, 200, {
        ok: true,
        resposta: String(resposta),
        cerebro,
        memorias_usadas: memorias.map((m) => ({ id: m._id, titulo: m.titulo, fonte: m.fonte, data: m.data })),
        pedacos_usados: pedacos.map((x) => ({ id: x._id, titulo: x.titulo, ordem: x.ordem, fonte: x.fonte, data: x.data, casa_origem: x.casa_origem || 'turquesa' })),
        busca_conjunta: buscaConjunta,
        preparo_falhas: falhasPreparo, // NOVO (02/01/2027): etapa que falhou vai dita, sem fingir
        pesquisa: { estado: pesquisa.estado, consulta: pesquisa.consulta || null, fontes: pesquisa.fontes || [] },
        // NOVO (31/12/2026): foto_recebida so true se viu de verdade.
        foto_recebida: fotoVista,
        foto_estado: fotoVista ? 'vista' : (foto.length ? 'falhou' : (fotoVeioInvalida ? 'invalida' : 'nao-veio')),
        video_recebido: videoAssistido,
        video_estado: videoAssistido ? (video[0].so_capa ? 'so-capa-vista' : 'assistido') : (video.length ? 'falhou' : (videoVeioInvalido ? 'invalido' : 'nao-veio')),
        // NOVO (31/12/2026): confirmacao honesta do ouvido. Sem
        // audio, invalido, falhou ou fallback: false, nunca fingido.
        audio_recebido: audioOuvido,
        audio_estado: audioOuvido ? 'ouvido' : (audio.length ? 'falhou' : (audioVeioInvalido ? 'invalido' : 'nao-veio')),
        inventario,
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
        titulo: corpo.titulo || '',
        nomeArquivo: corpo.nome || '',
        texto: extraido.texto,
        fonte: corpo.fonte || ('oficial, ' + (corpo.nome || extraido.formato)),
        formato: extraido.formato,
        nivel: corpo.nivel || 'so_pai',
        etiquetas,
        quemEnsinou: acesso.quem,
      });
      // NOVO (30/12/2026): duplicado volta 200 com aviso, sem
      // guardar de novo; titulo automatico vai dito no recado.
      return responder(res, resultado.duplicado ? 200 : 201, {
        ok: true, truncado: false, duplicado: Boolean(resultado.duplicado),
        titulo_automatico: Boolean(resultado.titulo_automatico), aviso: resultado.aviso || null,
        documento: { id: resultado.documento._id, titulo: resultado.documento.titulo, fonte: resultado.documento.fonte, formato: resultado.documento.formato, caracteres: resultado.documento.caracteres, pedacos: resultado.pedacos, nivel: resultado.documento.nivel, data: resultado.documento.data },
        recado: resultado.duplicado ? resultado.aviso
          : 'Guardei ' + resultado.pedacos + ' pedacos de "' + resultado.documento.titulo + '" no MongoDB.' + (resultado.aviso ? ' ' + resultado.aviso : '') + ' Agora pergunta de outro jeito que eu busco.',
      });
    } catch (erro) { return responder(res, 400, { ok: false, erro: erro.message }); }
  }

  // NOVO (30/12/2026, ordem do dono): alimentar SEM teto de
  // caracteres, em fatias. O Poco manda pedacos pequenos, a Casa
  // junta no disco temporario (nao na memoria), desdobra e grava
  // em lotes no MongoDB. Nada e cortado; fatia fora de ordem ou
  // grande demais falha honesto sem apagar o que ja chegou.
  const envios = new Map();
  function limparEnviosVelhos() {
    const agora = Date.now();
    for (const [id, envio] of envios) {
      if (agora - envio.criadoEm > 60 * 60 * 1000) {
        envios.delete(id);
        fs.promises.unlink(envio.caminho).catch(() => {});
      }
    }
  }
  async function alimentarIniciar(req, res) {
    const acesso = await autorizar(req, res);
    if (!acesso) return;
    if (acesso.nivel !== 'so_pai') return responder(res, 403, { ok: false, erro: 'Alimentar o Diamante Black e so o pai.' });
    limparEnviosVelhos();
    const corpo = req.body || {};
    const id = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
    const caminho = path.join(os.tmpdir(), 'diamante-black-envio-' + id + '.bin');
    await fs.promises.writeFile(caminho, Buffer.alloc(0));
    envios.set(id, {
      caminho, proximaParte: 0, bytes: 0, criadoEm: Date.now(),
      titulo: corpo.titulo, nome: corpo.nome, tipo: corpo.tipo,
      etiquetas: corpo.etiquetas, nivel: corpo.nivel || 'so_pai',
      ehTextao: corpo.ehTextao === true, quem: acesso.quem,
    });
    return responder(res, 201, { ok: true, upload_id: id, parte_bytes: TETOS_ALIMENTAR.parteBytes, sem_teto_caracteres: true });
  }
  async function alimentarParte(req, res) {
    const acesso = await autorizar(req, res);
    if (!acesso) return;
    if (acesso.nivel !== 'so_pai') return responder(res, 403, { ok: false, erro: 'Alimentar o Diamante Black e so o pai.' });
    try {
      const corpo = req.body || {};
      const envio = envios.get(corpo.upload_id);
      if (!envio) return responder(res, 404, { ok: false, erro: 'Envio nao achado (expirou?). Comeca de novo, nada foi guardado.' });
      if (Number(corpo.ordem) !== envio.proximaParte) {
        return responder(res, 409, { ok: false, erro: 'Fatia fora de ordem: esperava ' + envio.proximaParte + ', veio ' + corpo.ordem + '. Nada cortado, manda a certa.' });
      }
      const dados = Buffer.from(String(corpo.base64 || ''), 'base64');
      if (!dados.length) return responder(res, 400, { ok: false, erro: 'Fatia vazia.' });
      if (dados.length > 1024 * 1024) return responder(res, 413, { ok: false, erro: 'Fatia grande demais pra memoria do Render. Manda em fatias menores.' });
      await fs.promises.appendFile(envio.caminho, dados);
      envio.proximaParte += 1; envio.bytes += dados.length;
      return responder(res, 200, { ok: true, parte: envio.proximaParte, bytes: envio.bytes });
    } catch (erro) { return responder(res, 400, { ok: false, erro: erro.message }); }
  }
  async function alimentarFinalizar(req, res) {
    const acesso = await autorizar(req, res);
    if (!acesso) return;
    if (acesso.nivel !== 'so_pai') return responder(res, 403, { ok: false, erro: 'Alimentar o Diamante Black e so o pai.' });
    const corpo = req.body || {};
    const envio = envios.get(corpo.upload_id);
    if (!envio) return responder(res, 404, { ok: false, erro: 'Envio nao achado (expirou?). Comeca de novo, nada foi guardado.' });
    envios.delete(corpo.upload_id);
    try {
      const buffer = await fs.promises.readFile(envio.caminho);
      const extraido = envio.ehTextao
        ? extrairTexto({ texto: buffer.toString('utf8') })
        : extrairTextoDeBuffer(buffer, { nome: envio.nome, tipo: envio.tipo });
      const etiquetas = Array.isArray(envio.etiquetas) ? envio.etiquetas
        : String(envio.etiquetas || '').split(',').map((x) => x.trim()).filter(Boolean);
      const resultado = await memoria.alimentar({
        titulo: envio.titulo || '',
        nomeArquivo: envio.nome || '',
        texto: extraido.texto,
        fonte: 'oficial, ' + (envio.nome || extraido.formato),
        formato: extraido.formato,
        nivel: envio.nivel,
        etiquetas,
        quemEnsinou: envio.quem,
      });
      // NOVO (30/12/2026): duplicado volta 200 com aviso; titulo
      // automatico vai dito no recado.
      return responder(res, resultado.duplicado ? 200 : 201, {
        ok: true, truncado: false, duplicado: Boolean(resultado.duplicado),
        titulo_automatico: Boolean(resultado.titulo_automatico), aviso: resultado.aviso || null,
        documento: { id: resultado.documento._id, titulo: resultado.documento.titulo, fonte: resultado.documento.fonte, formato: resultado.documento.formato, caracteres: resultado.documento.caracteres, pedacos: resultado.pedacos, nivel: resultado.documento.nivel, data: resultado.documento.data },
        recado: resultado.duplicado ? resultado.aviso
          : 'Guardei ' + resultado.pedacos + ' pedacos de "' + resultado.documento.titulo + '" no MongoDB, inteiro, sem corte.' + (resultado.aviso ? ' ' + resultado.aviso : '') + ' Agora pergunta de outro jeito que eu busco.',
      });
    } catch (erro) { return responder(res, 400, { ok: false, erro: erro.message }); }
    finally { fs.promises.unlink(envio.caminho).catch(() => {}); }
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

  // NOVO (30/12/2026, pedido do dono): excluir documento, so o pai
  // e so com confirmacao explicita no corpo (confirmar: true).
  async function excluirDocumento(req, res) {
    const acesso = await autorizar(req, res);
    if (!acesso) return;
    if (acesso.nivel !== 'so_pai') return responder(res, 403, { ok: false, erro: 'Excluir documento e so o pai.' });
    const corpo = req.body || {};
    if (corpo.confirmar !== true) {
      return responder(res, 400, { ok: false, erro: 'Sem confirmacao nao excluo nada. Confirma na tela primeiro.' });
    }
    try {
      const resultado = await memoria.excluirDocumento(corpo.id);
      return responder(res, 200, {
        ok: true, excluido: true,
        documento: { id: resultado.documento._id, titulo: resultado.documento.titulo },
        pedacos_excluidos: resultado.pedacos_excluidos,
        recado: 'Exclui "' + resultado.documento.titulo + '" e os ' + resultado.pedacos_excluidos + ' pedacos dele do MongoDB.',
      });
    } catch (erro) { return responder(res, erro.codigo || 400, { ok: false, erro: erro.message }); }
  }

  return { conversar, ensinar, corrigir, listarMemoria, alimentar, alimentarIniciar, alimentarParte, alimentarFinalizar, listarDocumentos, excluirDocumento };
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
  app.post('/diamante-black/alimentar/iniciar', handlers.alimentarIniciar);
  app.post('/diamante-black/alimentar/parte', handlers.alimentarParte);
  app.post('/diamante-black/alimentar/finalizar', handlers.alimentarFinalizar);
  app.get('/diamante-black/documentos', handlers.listarDocumentos);
  app.post('/diamante-black/documentos/excluir', handlers.excluirDocumento); // NOVO 30/12: excluir com confirmacao
  return handlers;
}

module.exports = { criarHandlers, montarRotas };
