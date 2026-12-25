'use strict';
// NOVO (21/12/2026, aprovado pelo dono): vídeo que vem com LINK.
// O correio (Chave Mestra) trabalha em paralelo para o carteiro (bot) não
// deixar a pessoa esperando: colhe título/legenda/texto do link AO MESMO
// TEMPO em que baixa o vídeo, manda o trecho para a IA de visão e devolve
// a resposta com teto total de 80 segundos. Se o download enrolar, responde
// rápido pelo que colheu do link, sem inventar conteúdo.
// O arquivo temporário fica no máximo 2 minutos e apaga sozinho.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { safeFetch, tryJson } = require('./http');
const { baixarTrechoYoutubeArquivo, baixarTrechoYtdlpArquivo } = require('./baixar');
const { execFile } = require('child_process');

const TETO_TOTAL_MS = 80 * 1000;
const ORCAMENTO_DOWNLOAD_MS = 38 * 1000;
const LIMITE_VIDEO_BYTES = 8 * 1024 * 1024;

const HOSTS_VIDEO = /(instagram\.com|tiktok\.com|facebook\.com|fb\.watch|twitter\.com|x\.com|youtube\.com|youtu\.be|pinterest\.)/i;

function detectarLinkVideo(mensagem) {
  const texto = String(mensagem || '');
  const links = texto.match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  for (const bruto of links) {
    const link = bruto.replace(/[.,;!?]+$/, '');
    if (HOSTS_VIDEO.test(link) || /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(link)) return link;
  }
  return '';
}

// NOVO (21/12/2026, pedido do dono): WhatsApp é cheio de link de blog,
// notícia e site de todo tipo — não só rede social. Qualquer link http(s)
// entra no mesmo caminho de abrir e ler de verdade. Fora só convite de
// grupo do WhatsApp (não tem conteúdo pra ler) e a própria casa.
function detectarLinkGeral(mensagem) {
  const texto = String(mensagem || '');
  const links = texto.match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  for (const bruto of links) {
    const link = bruto.replace(/[.,;!?]+$/, '');
    if (/chat\.whatsapp\.com|chave-mestre\.onrender\.com/i.test(link)) continue;
    return link;
  }
  return '';
}

const limparHtml = (s) => String(s || '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&ccedil;/gi, 'ç').replace(/&atilde;/gi, 'ã').replace(/&otilde;/gi, 'õ')
  .replace(/&aacute;/gi, 'á').replace(/&eacute;/gi, 'é').replace(/&iacute;/gi, 'í')
  .replace(/&oacute;/gi, 'ó').replace(/&uacute;/gi, 'ú').replace(/&nbsp;/gi, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

function meta(html, nomes) {
  for (const nome of nomes) {
    const re = new RegExp('<meta[^>]+(?:property|name)=["\']' + nome + '["\'][^>]+content=["\']([^"\']+)["\']', 'i');
    const re2 = new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']' + nome + '["\']', 'i');
    const m = html.match(re) || html.match(re2);
    if (m) return limparHtml(m[1]);
  }
  return '';
}

// NOVO (21/12/2026, pedido do dono): a descricao que rede social entrega
// vem comecando com "7 likes, 0 comments - conta on data: legenda".
// So mandar a IA nao falar nao resolveu (ela repetiu no teste). Entao
// tira curtida/comentario/compartilhamento ANTES de entregar pra IA.
// So mexe em link de rede social: materia de blog/noticia fica intacta.
function limparEngajamento(texto, link) {
  const t = String(texto || '');
  if (!/(instagram\.com|facebook\.com|fb\.watch|tiktok\.com|twitter\.com|x\.com)/i.test(String(link || ''))) return t;
  return t
    .replace(/^\s*[\d.,]+\s*(?:likes?|curtidas?)\s*,\s*[\d.,]+\s*(?:comments?|coment[áa]rios?)\s*[-–—]\s*(\S+)\s+(?:on|em)\s+[^:]{0,80}:\s*/i, 'Conta: $1. ')
    .replace(/\b[\d.,]+\s*(?:likes?|curtidas?|comments?|coment[áa]rios?|shares?|compartilhamentos?)\b[,;]?\s*/gi, '')
    .replace(/\s{2,}/g, ' ').trim();
}

// Colhe o texto solto do link (título, legenda/descrição, capa) sem IA:
// é leitura direta da página, em paralelo com o download.
async function colherTextoDoLink(link, timeoutMs) {
  try {
    const r = await safeFetch(link, {
      timeoutMs: Math.max(3000, Math.min(timeoutMs, 10000)),
      maxBytes: 600 * 1024,
      headers: { Accept: 'text/html,*/*;q=0.5', 'User-Agent': 'Mozilla/5.0 (compatible; ChaveMestra/1.0)' },
    });
    const html = r.buf.toString('utf8');
    const titulo = meta(html, ['og:title', 'twitter:title'])
      || limparHtml((html.match(/<title[^>]*>([^<]+)<\/title>/i) || [])[1] || '');
    const descricao = meta(html, ['og:description', 'twitter:description', 'description']);
    const capa = meta(html, ['og:image', 'twitter:image']);
    const videoDireto = meta(html, ['og:video:secure_url', 'og:video:url', 'og:video']);
    const semRuido = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<(nav|header|footer|aside|form)[\s\S]*?<\/\1>/gi, ' ');
    const paragrafos = [...semRuido.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((m) => limparHtml(m[1])).filter((t) => t.length >= 40);
    const corpo = [...new Set(paragrafos)].join('\n').slice(0, 4000);
    return { titulo: limparEngajamento(titulo.slice(0, 300), link), descricao: limparEngajamento(descricao.slice(0, 1200), link), capa, videoDireto, corpo };
  } catch {
    return { titulo: '', descricao: '', capa: '', videoDireto: '', corpo: '' };
  }
}

async function buscarJson(url, opcoes, timeoutMs) {
  const r = await safeFetch(url, { ...opcoes, timeoutMs: Math.max(3000, timeoutMs), maxBytes: 1024 * 1024 });
  return tryJson(r.contentType, r.buf.toString('utf8')) || null;
}

// Mesmas APIs de download que a porta /download já usa, agora com relógio
// próprio dentro do orçamento total (antes estourava nos 25s da casa).
async function linkDiretoDoVideo(link, timeoutMs) {
  if (/\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(link)) return link;
  try {
    if (/tiktok\.com/i.test(link)) {
      const d = await buscarJson('https://www.tikwm.com/api/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ url: link, hd: '1' }).toString(),
      }, timeoutMs);
      return d?.data?.hdplay || d?.data?.play || '';
    }
    if (/(twitter\.com|x\.com)/i.test(link)) {
      const m = /(?:twitter\.com|x\.com)\/([^/]+)\/status\/(\d+)/i.exec(link);
      if (m) {
        const d = await buscarJson(`https://api.fxtwitter.com/${m[1]}/status/${m[2]}`, {}, timeoutMs);
        const videos = d?.tweet?.media?.videos || [];
        const melhor = videos.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
        if (melhor?.url) return melhor.url;
      }
    }
    // NOVO (21/12/2026): essa API oscila (500 depois de 30s). Duas chamadas
    // em paralelo, vale a primeira que responder com vídeo.
    const chamar = () => buscarJson(`https://freeapi.pro/api/alldl?url=${encodeURIComponent(link)}`, {}, timeoutMs)
      .then((d) => d?.mediaInfo?.videoUrl || d?.url || d?.download || '')
      .then((u) => { if (!u) throw new Error('sem video'); return u; });
    // NOVO (21/12/2026): instâncias públicas do Cobalt em paralelo também,
    // porque a API acima oscila demais. Vale a primeira que entregar vídeo.
    const cobalt = (base) => buscarJson(base + '/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: link }),
    }, timeoutMs).then((d) => {
      const u = d?.url || (Array.isArray(d?.picker) && (d.picker.find((p) => p.type === 'video') || d.picker[0])?.url) || '';
      if (!u) throw new Error('sem video');
      return u;
    });
    return await Promise.any([
      chamar(), chamar(),
      cobalt('https://cobaltapi.kittycat.boo'),
      cobalt('https://api.cobalt.liubquanti.click'),
      cobalt('https://cobaltapi.squair.xyz'),
      cobalt('https://cobaltapi.cjs.nz'),
    ]).catch(() => '');
  } catch {
    return '';
  }
}

function guardarTemporario(buf, mime) {
  const ext = mime === 'video/webm' ? '.webm' : mime === 'video/quicktime' ? '.mov' : '.mp4';
  const caminho = path.join(os.tmpdir(), 'cm-link-' + crypto.randomBytes(10).toString('hex') + ext);
  fs.writeFileSync(caminho, buf);
  const timer = setTimeout(() => fs.unlink(caminho, () => {}), 2 * 60 * 1000);
  if (timer.unref) timer.unref();
  return caminho;
}

async function baixarArquivoDoLink(link, direto, timeoutMs) {
  // NOVO (21/12/2026): vídeo de qualquer rede social primeiro pelo
  // yt-dlp da casa (provado no reel do teste); API de download de reserva.
  // Nada de rota só pra um sistema: vale pra todos os links sociais.
  if (!/\.(mp4|webm|mov|m4v)(\?|$)/i.test(link) && !/(youtube\.com|youtu\.be)/i.test(link)) {
    const trecho = await baixarTrechoYtdlpArquivo(link, 90, Math.min(timeoutMs, 25000)).catch(() => null);
    if (trecho?.buf?.length && trecho.buf.length <= LIMITE_VIDEO_BYTES) return trecho;
    if (trecho?.caminho) {
      const comprimido = await cortarTrecho(trecho.caminho, 15000).catch(() => null);
      if (comprimido) return comprimido;
    }
  }
  if (/(youtube\.com|youtu\.be)/i.test(link)) {
    const t0 = Date.now();
    const trecho = await baixarTrechoYoutubeArquivo(link, 90, Math.min(timeoutMs, 30000)).catch(() => null);
    if (!trecho) return await youtubeReserva(link, timeoutMs - (Date.now() - t0));
    const buf = fs.readFileSync(trecho.caminho);
    return { buf, mime: 'video/mp4', caminho: trecho.caminho };
  }
  // Reserva: se o yt-dlp não pegou, tenta as APIs de download.
  if (!direto) direto = await linkDiretoDoVideo(link, Math.min(20000, timeoutMs)).catch(() => '');
  if (!direto) return null;
  // NOVO (21/12/2026): reel de notícia veio com 22 MB e estourou a trava de
  // 8 MB da visão. Baixa até 32 MB para o disco e corta/comprime o trecho.
  const r = await safeFetch(direto, {
    timeoutMs: Math.max(3000, timeoutMs),
    maxBytes: 32 * 1024 * 1024,
    headers: { Accept: 'video/*,*/*;q=0.5', 'User-Agent': 'Mozilla/5.0 (compatible; ChaveMestra/1.0)' },
  });
  if (!r.ok || r.truncated || !r.buf.length) return null;
  const ct = String(r.contentType || '').split(';')[0].trim().toLowerCase();
  const mime = /^video\/(mp4|webm|quicktime)$/.test(ct) ? ct : 'video/mp4';
  const caminho = guardarTemporario(r.buf, mime);
  if (r.buf.length <= LIMITE_VIDEO_BYTES) return { buf: r.buf, mime, caminho };
  const trecho = await cortarTrecho(caminho, Math.max(5000, timeoutMs - 5000)).catch(() => null);
  return trecho;
}

async function cortarTrecho(caminhoEntrada, timeoutMs) {
  let bin = 'ffmpeg';
  try { bin = require('ffmpeg-static') || bin; } catch { /* usa o do sistema, se tiver */ }
  const caminho = caminhoEntrada.replace(/\.(mp4|webm|mov)$/i, '-trecho.mp4');
  const ok = await new Promise((resolve) => {
    execFile(bin, ['-y', '-i', caminhoEntrada, '-t', '90', '-vf', 'scale=-2:480',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30',
      '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', caminho],
      { timeout: Math.max(5000, timeoutMs), maxBuffer: 4 * 1024 * 1024 }, (err) => resolve(!err));
  });
  let tamanho = 0;
  try { tamanho = fs.statSync(caminho).size; } catch { tamanho = 0; }
  if (!ok || !tamanho || tamanho > LIMITE_VIDEO_BYTES) {
    fs.unlink(caminho, () => {});
    return null;
  }
  const timer = setTimeout(() => fs.unlink(caminho, () => {}), 2 * 60 * 1000);
  if (timer.unref) timer.unref();
  return { buf: fs.readFileSync(caminho), mime: 'video/mp4', caminho };
}

const comPrazo = (promessa, ms) => Promise.race([
  promessa,
  new Promise((resolve) => { const t = setTimeout(() => resolve(null), ms); if (t.unref) t.unref(); }),
]);

// Caminho rápido inteiro. Devolve { text, midias, aliasUsado, provider } ou
// null quando nem texto do link nem vídeo vieram (aí o chat segue como hoje).
async function analisarLinkVideo({ mensagem, link, providers, personalidade }) {
  const inicio = Date.now();
  const restante = () => TETO_TOTAL_MS - (Date.now() - inicio);

  // Em paralelo: texto do link de um lado, download do vídeo do outro.
  // NOVO (21/12/2026): trecho do YouTube precisa de mais folego que 38s
  // (teste real caiu no honesto). YouTube ganha 55s dentro do teto de 80s.
  const orcamento = /(youtube\.com|youtu\.be)/i.test(link) ? 55 * 1000 : ORCAMENTO_DOWNLOAD_MS;
  const pTexto = colherTextoDoLink(link, orcamento);
  // NOVO (21/12/2026): YouTube primeiro direto no Gemini, sem baixar nada,
  // com a legenda sendo colhida em paralelo pra falha caber nos 80s.
  let pularYt = false;
  if (/(youtube\.com|youtu\.be)/i.test(link)) {
    const direto = await assistirYoutubeDireto({ mensagem, link, providers, personalidade });
    if (direto) return direto;
    pularYt = true;
  }
  const pVideo = (async () => {
    if (pularYt) return null; // Gemini ja tentou; yt-dlp estourava o relogio
    // DECISÃO DO DONO (21/12/2026): link se responde entrando e lendo o
    // contexto/legenda, resumido no jeito dele — igual o primeiro resumão
    // da BYD. Assistir vídeo é o caminho do vídeo puro, etapa seguinte.
    // NOVO (21/12/2026, aprovado pelo dono): link do YouTube a casa baixa
    // o trecho com os cookies do jeito certo (igual o !yt), assiste e
    // apaga o temporario em ate 2 min. Os outros links seguem na legenda.
    // NOVO (21/12/2026): Instagram com cookies da conta descartavel baixa o
    // trecho e a visao assiste; falhou, cai na legenda como antes.
    if (/instagram\.com/i.test(link)) {
      const sobraIg = orcamento - (Date.now() - inicio);
      if (sobraIg < 8000) return null;
      const { baixarTrechoYtdlpArquivo } = require('./baixar');
      const trechoIg = await baixarTrechoYtdlpArquivo(link, 90, Math.min(sobraIg, 30000), 'download-instagram', true).catch(() => null);
      if (trechoIg?.buf?.length && trechoIg.buf.length <= LIMITE_VIDEO_BYTES) return trechoIg;
      if (trechoIg?.caminho) return await cortarTrecho(trechoIg.caminho, 12000).catch(() => null);
      return null;
    }
    if (!/(youtube\.com|youtu\.be)/i.test(link)) return null;
    if (!HOSTS_VIDEO.test(link) && !/\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(link)) return null;
    const direto = /(youtube\.com|youtu\.be|instagram\.com|facebook\.com|fb\.watch|tiktok\.com|twitter\.com|x\.com|pinterest\.)/i.test(link)
      ? ''
      : await linkDiretoDoVideo(link, Math.min(30000, orcamento));
    const sobra = orcamento - (Date.now() - inicio);
    if (sobra < 3000) return null;
    return baixarArquivoDoLink(link, direto, sobra).catch(() => null);
  })();

  const [texto, video] = await Promise.all([
    comPrazo(pTexto, Math.max(3000, Math.min(orcamento, restante() - 10000))),
    comPrazo(pVideo, orcamento),
  ]);
  const info = texto || { titulo: '', descricao: '', capa: '' };
  const contexto = [info.titulo && 'Título: ' + info.titulo, info.descricao && 'Legenda/descrição: ' + info.descricao,
    info.corpo && 'Texto da página:\n' + info.corpo]
    .filter(Boolean).join('\n');

  if (video && video.buf && video.buf.length) {
    try {
      const r = await providers.generateText(undefined, {
        system: personalidade + '\n\nVocê recebeu um vídeo de verdade (trecho de até 1 minuto e meio) junto da pergunta. Assista, ouça e responda sobre o conteúdo real dele, sem inventar. Se o título/legenda do link ajudar, use junto, mas quem manda é o que acontece no vídeo.',
        prompt: `Usuário: ${mensagem}\n${contexto ? '[Texto do link]\n' + contexto + '\n' : ''}Assistente:`,
        max_tokens: 700,
        temperature: 0,
        midias: [{ tipo: 'video', mime: video.mime, base64: video.buf.toString('base64') }],
        timeoutMs: Math.max(10000, Math.min(restante() - 2000, 40000)),
        maxTentativas: 1,
      });
      const textoResposta = String(r.text || '').trim();
      if (textoResposta) return { text: textoResposta, midias: [], aliasUsado: 'video-link', provider: r.provider };
    } catch { /* visão falhou: cai para o texto do link, sem empilhar espera */ }
  }

  const ehVideo = HOSTS_VIDEO.test(link) || /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(link);
  // NOVO (21/12/2026): link de video sem legenda nao cai pra IA pesquisar
  // o codigo do video na internet (saiu lixo no teste). Responde honesto.
  if (!contexto) {
    if (!ehVideo) return null;
    return {
      text: 'Não consegui abrir esse vídeo agora, mano. Manda de novo daqui a pouco ou joga o vídeo direto aqui no grupo que eu assisto.',
      midias: [],
      aliasUsado: 'video-link-texto',
    };
  }
  // Sem vídeo (download enrolou/falhou): responde rápido pelo texto real do
  // link, dizendo que não conseguiu abrir o vídeo. Nada inventado.
  try {
    const r = await providers.generateText(undefined, {
      system: personalidade + (ehVideo
        ? '\n\nResponda em português do Brasil, explicando a matéria inteira sem encurtar, no seu jeito descolado, igual você fez da primeira vez. Nada de curtida, comentário ou compartilhamento. Use SÓ o título/legenda do link abaixo. Avise com naturalidade que não conseguiu abrir o vídeo em si agora, então está falando pelo que o link mostra. Nunca invente o conteúdo do vídeo.'
        : '\n\nVocê abriu o link que a pessoa mandou e leu o conteúdo real da página abaixo. Responda em português do Brasil, curto e direto, usando SÓ esse conteúdo. Se a pessoa só jogou o link, conte do que se trata. Nunca invente nada que não esteja no texto.'),
      prompt: `Usuário: ${mensagem}\n[Texto do link]\n${contexto}\nAssistente:`,
      max_tokens: 1500,
      temperature: 0,
      timeoutMs: Math.max(8000, Math.min(restante() - 2000, 30000)),
    });
    const textoResposta = String(r.text || '').trim();
    if (textoResposta) return { text: textoResposta, midias: [], aliasUsado: 'video-link-texto', provider: r.provider };
  } catch { /* IA fora: entrega o texto real do link mesmo assim */ }
  return {
    text: (ehVideo ? 'Não consegui abrir o vídeo em si agora, mas pelo link é isso aqui: ' : 'Abri o link, é isso aqui: ')
      + (info.descricao || info.corpo || info.titulo).slice(0, 500),
    midias: [],
    aliasUsado: 'video-link-texto',
  };
}

module.exports = { detectarLinkVideo, detectarLinkGeral, analisarLinkVideo, TETO_TOTAL_MS };

// NOVO (21/12/2026): reserva do YouTube quando o trecho cortado falha.
async function youtubeReserva(link, restanteMs) {
  if (restanteMs < 8000) return null;
  const { baixarYoutubePequenoArquivo } = require('./baixar');
  const p = await baixarYoutubePequenoArquivo(link, restanteMs - 2000).catch(() => null);
  if (!p) return null;
  const buf = fs.readFileSync(p.caminho);
  if (buf.length <= LIMITE_VIDEO_BYTES) return { buf, mime: 'video/mp4', caminho: p.caminho };
  return cortarTrecho(p.caminho, 12000).catch(() => null);
}

// NOVO (21/12/2026): YouTube assistido direto pelo Gemini, sem baixar nada.
function normalizarYoutube(link) {
  const m = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|embed\/|live\/))([A-Za-z0-9_-]{11})/i.exec(String(link || ''));
  return m ? 'https://www.youtube.com/watch?v=' + m[1] : '';
}
async function assistirYoutubeDireto({ mensagem, link, providers, personalidade }) {
  const url = normalizarYoutube(link);
  if (!url) return null;
  try {
    const r = await providers.generateText(undefined, {
      system: personalidade + '\n\nVocê está assistindo de verdade um vídeo do YouTube (os primeiros minutos) junto da pergunta. Assista, ouça e responda sobre o conteúdo real dele, sem inventar, no seu jeito descolado. Nada de curtida, comentário ou número de visualização.',
      prompt: `Usuário: ${mensagem}\nAssistente:`,
      max_tokens: 700,
      temperature: 0,
      midias: [{ tipo: 'youtube', url }],
      timeoutMs: 35000,
      maxTentativas: 1,
    });
    const texto = String(r.text || '').trim();
    if (texto) return { text: texto, midias: [], aliasUsado: 'video-link-youtube', provider: r.provider };
  } catch (e) {
    console.warn('[yt-gemini] ' + String((e && e.message) || e).slice(0, 300));
  }
  return null;
}

// NOVO (25/12/2026, aprovado pelo dono): regra de nao inventar tambem no
// caminho de link. O numero que nao esta no texto da pagina nao vira
// numero inventado nem desculpa de limite de API que nao aconteceu.
// So acrescentando: a funcao anterior continua inteira acima.
const analisarLinkVideoOriginal = analisarLinkVideo;
async function analisarLinkVideoV2(args) {
  const regra = 'REGRA DE NAO INVENTAR: se o dado que a pessoa pediu (quantidade, total, numero, preco, data ou qualquer outro) NAO esta no texto/legenda do link nem no que voce viu de verdade no video, diga honestamente que esse dado nao esta na pagina ou que voce nao conseguiu ver ele agora. '
    + 'NUNCA invente numero nem desculpa: nada de limite diario, API de metadados, bloqueio ou erro tecnico que nao aconteceu de verdade. '
    + 'Pagina que carrega a lista por JavaScript pode nao mostrar a quantidade no texto: fale isso, sem inventar o numero.';
  return analisarLinkVideoOriginal({
    ...args,
    personalidade: String((args && args.personalidade) || '') + '\n\n' + regra,
  });
}
module.exports.analisarLinkVideo = analisarLinkVideoV2;
