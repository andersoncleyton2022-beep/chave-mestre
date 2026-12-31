'use strict';
// NOVO (30/12/2026, ordem do dono): poderes do Diamante Black —
// pesquisa na internet e visao de foto, reusando as APIs que a Casa
// ja tem (grupo "busca" Tavily/Exa em lib/busca.js e o Gemini
// multimodal do rodizio em lib/providers.js). Nada de chave nova,
// nada simulado: pesquisa so quando o pai pede ou pergunta fato de
// agora, fonte real entra no prompt; foto so a que vem anexada.
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// Mesmo espirito da trava de pesquisa do Diamante Bot (lib/chat.js):
// pedido explicito ou fato de agora vai pra busca; pedir midia pra
// mandar continua caminho de midia, nao pesquisa.
function querPesquisaWeb(mensagem) {
  const t = norm(mensagem).replace(/^\[[^\]]+\]:\s*/, '');
  const querMidia = /\b(video|filme|serie|anime|novela|musica|audio|foto|imagem|retrato)\b/.test(t)
    && /\b(manda|mande|envia|envie|joga|jogue|baixa|baixe|toca|toque|coloca|bota)\b/.test(t);
  if (querMidia) return false;
  const explicito = /\b(pesquis\w*|busc\w*|procur\w*|olh\w*|vej\w*|ve|confir\w*|chec\w*|verific\w*)\b[^.?!]{0,50}\b(internet|web|google|net|online)\b/.test(t)
    || /\b(internet|web|google)\b[^.?!]{0,50}\b(pesquis\w*|busc\w*|procur\w*|olh\w*)\b/.test(t)
    || /\b(pesquisa|pesquise|pesquisar)\b/.test(t)
    || /\b(noticia|noticias|ultimas|hoje|agora|atual|atualmente|preco|valor|cotacao|placar|resultado do jogo)\b[^.?!]{0,60}\b(hoje|agora|atual|ultim\w*)\b/.test(t);
  if (explicito) return true;
  return /\bja\s+(postou|saiu|aconteceu|comecou|terminou|publicou|lancou|estreou|teve)\b/.test(t)
    || /\b(postou|saiu|publicou|lancou)\s+(hoje|agora|ja)\b/.test(t);
}

function limparConsultaPesquisa(mensagem) {
  let q = String(mensagem || '').replace(/^\[[^\]]+\]:\s*/, '');
  q = q.replace(/\b(diamante\s*black|filho)\b/gi, ' ');
  q = q.replace(/\b(pesquise|pesquisa|pesquisar|busque|busca|buscar|procure|procura|procurar|olhe|olha|olhar|veja|ve|confira|confere|checa|verifica)\b[^.?!]{0,30}?\b(na|no|pela|pelo)?\s*(internet|web|google|net|online)\b/gi, ' ');
  q = q.replace(/\b(na|no)\s+(internet|web|google|net)\b/gi, ' ');
  q = q.replace(/\s+/g, ' ').replace(/^[\s,;:?!.-]+|[\s,;:]+$/g, '').trim();
  return (q || String(mensagem || '')).slice(0, 300);
}

// buscar(consulta) -> resultado de lib/busca.js buscarWeb.
// Devolve estado honesto + fontes reais (titulo, url, trecho).
async function pesquisarNaInternet(mensagem, { buscar } = {}) {
  if (!querPesquisaWeb(mensagem)) return { estado: 'nao-pedida', fontes: [] };
  if (typeof buscar !== 'function') return { estado: 'sem-busca-ligada', fontes: [] };
  const consulta = limparConsultaPesquisa(mensagem);
  try {
    const r = await buscar(consulta);
    if (!r || !r.ok || !(r.resultados || []).length) {
      return { estado: 'sem-resultado', consulta, fontes: [], motivo: (r && r.motivo) || 'sem_resultado' };
    }
    return {
      estado: 'ok', consulta, alias: r.aliasUsado || 'busca',
      resposta_busca: String(r.resposta || '').slice(0, 1200),
      fontes: r.resultados.slice(0, 5).map((f) => ({
        titulo: String(f.titulo || f.title || 'Fonte').slice(0, 200),
        url: String(f.url || ''),
        trecho: String(f.trecho || f.resumo || f.conteudo || f.content || f.snippet || '').slice(0, 900),
      })).filter((f) => f.url),
    };
  } catch (erro) {
    return { estado: 'falhou', consulta, fontes: [], erro: erro.message };
  }
}

// Foto anexada: aceita { imagem|foto: dataUri } ou
// { midias:[{tipo:'imagem',mime,base64|dataUri}] }. So imagem,
// teto ~6 MB de base64 (corpo da porta e 8 MB). URL de fora nao
// entra: nada de buscar foto de terceiro sem o pai mandar.
const MIMES_FOTO = /^image\/(png|jpe?g|webp|gif|heic|heif)$/i;
function normalizarFoto(corpo) {
  if (!corpo || typeof corpo !== 'object') return [];
  const brutas = [];
  if (Array.isArray(corpo.midias)) brutas.push(...corpo.midias);
  for (const campo of ['imagem', 'foto']) if (corpo[campo]) brutas.push(corpo[campo]);
  const saida = [];
  for (const bruta of brutas.slice(0, 2)) {
    let mime = ''; let base64 = '';
    if (typeof bruta === 'string') {
      const m = bruta.match(/^data:([^;,]+);base64,(.+)$/s);
      if (m) { mime = m[1]; base64 = m[2]; }
    } else if (bruta && typeof bruta === 'object') {
      const fonte = bruta.dataUri || bruta.data_uri || '';
      const m = typeof fonte === 'string' && fonte.match(/^data:([^;,]+);base64,(.+)$/s);
      if (m) { mime = m[1]; base64 = m[2]; }
      else { mime = String(bruta.mime || bruta.mimetype || ''); base64 = String(bruta.base64 || bruta.data || ''); }
    }
    mime = mime.toLowerCase().split(';')[0].trim();
    base64 = base64.replace(/\s/g, '');
    if (!MIMES_FOTO.test(mime) || !base64 || base64.length > 8 * 1024 * 1024) continue;
    saida.push({ tipo: 'imagem', mime, base64 });
  }
  return saida;
}

// NOVO (31/12/2026, ouvido dos 3 juntos, pode do dono): audio
// anexado no campo audio (dataUri) ou {mime,base64}, ou em
// midias:[{tipo:'audio',...}]. So audio de verdade entra: mime de
// audio conhecido (ogg/opus do WhatsApp, mp3, m4a, wav, webm, aac,
// flac) e base64 valido. URL de fora nao entra. Quem ouve e o
// rodizio multimodal da Casa (Gemini), igual a foto.
const MIMES_AUDIO = /^audio\/(ogg|opus|mpeg|mp3|mp4|x-m4a|m4a|wav|x-wav|webm|aac|flac)$/i;
function normalizarAudio(corpo) {
  if (!corpo || typeof corpo !== 'object') return [];
  const brutas = [];
  if (Array.isArray(corpo.midias)) brutas.push(...corpo.midias.filter((m) => m && /audio/i.test(String(m.tipo || m.mime || m.mimetype || ''))));
  if (corpo.audio) brutas.push(corpo.audio);
  const saida = [];
  for (const bruta of brutas.slice(0, 1)) {
    let mime = ''; let base64 = '';
    if (typeof bruta === 'string') {
      const m = bruta.match(/^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/s);
      if (m) { mime = m[1]; base64 = m[2]; }
    } else if (bruta && typeof bruta === 'object') {
      const fonte = bruta.dataUri || bruta.data_uri || '';
      const m = typeof fonte === 'string' && fonte.match(/^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/s);
      if (m) { mime = m[1]; base64 = m[2]; }
      else { mime = String(bruta.mime || bruta.mimetype || ''); base64 = String(bruta.base64 || bruta.data || ''); }
    }
    mime = mime.toLowerCase().split(';')[0].trim();
    base64 = base64.replace(/\s/g, '');
    if (!MIMES_AUDIO.test(mime) || base64.length < 100 || base64.length > 8 * 1024 * 1024) continue;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) continue;
    saida.push({ tipo: 'audio', mime, base64 });
  }
  return saida;
}

// NOVO (31/12/2026, video dos 3 juntos, pode do dono): video no
// campo video (dataUri video/* ate ~8 MB de arquivo, ou so a capa
// como imagem com video_so_capa) ou video_url do YouTube (vai
// direto pro Gemini nativo, sem baixar aqui). URL qualquer de fora
// nao entra. video_parcial/legenda/duracao acompanham pra ele dizer
// so o que o trecho/capa mostra, sem inventar o resto.
const MIMES_VIDEO = /^video\/(mp4|webm|quicktime|x-m4v|m4v|3gpp|mpeg|ogg)$/i;
function normalizarVideo(corpo) {
  if (!corpo || typeof corpo !== 'object') return [];
  const extras = {
    parcial: corpo.video_parcial === true,
    so_capa: corpo.video_so_capa === true,
    legenda: String(corpo.video_legenda || '').slice(0, 2000),
    duracao_segundos: Number(corpo.video_duracao_segundos) || null,
  };
  const url = String(corpo.video_url || '').trim();
  const yt = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|embed\/|live\/))([A-Za-z0-9_-]{11})/i);
  if (yt) return [{ tipo: 'youtube', url: 'https://www.youtube.com/watch?v=' + yt[1], ...extras }];
  const bruta = corpo.video;
  if (!bruta) return [];
  let mime = ''; let base64 = '';
  if (typeof bruta === 'string') {
    const m = bruta.match(/^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/s);
    if (m) { mime = m[1]; base64 = m[2]; }
  } else if (typeof bruta === 'object') {
    const fonte = bruta.dataUri || bruta.data_uri || '';
    const m = typeof fonte === 'string' && fonte.match(/^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/s);
    if (m) { mime = m[1]; base64 = m[2]; }
    else { mime = String(bruta.mime || bruta.mimetype || ''); base64 = String(bruta.base64 || bruta.data || ''); }
  }
  mime = mime.toLowerCase().split(';')[0].trim();
  base64 = base64.replace(/\s/g, '');
  if (base64.length < 100 || base64.length > 12 * 1024 * 1024) return [];
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return [];
  if (MIMES_VIDEO.test(mime)) return [{ tipo: 'video', mime, base64, ...extras }];
  if (extras.so_capa && MIMES_FOTO.test(mime)) return [{ tipo: 'imagem', mime, base64, ...extras, so_capa: true }];
  return [];
}

module.exports = { querPesquisaWeb, limparConsultaPesquisa, pesquisarNaInternet, normalizarFoto, normalizarAudio, normalizarVideo };
