'use strict';
// Porta única de conversa (POST /v1/chat): a mesma inteligência do Chat IA do
// painel, mas no servidor. Quem chama (AutoResponder, outro projeto) manda só
// a mensagem + a Chave Mestra; aqui dentro a IA decide, chama a API cadastrada
// certa pelo proxy interno e devolve texto pronto + mídias reais.
// Sem isto, /v1/ai sozinho só conversa: ele NÃO chama as APIs cadastradas.
const store = require('./store');
const providers = require('./providers');
const midiasTemp = require('./midias');
const { baixarYoutube, baixarYoutubeArquivo, baixarYoutubeAudioArquivo } = require('./baixar');
const { safeFetch, isTextual, tryJson } = require('./http');
const { applyAuth } = require('./items');
const cardJogo = require('./card-jogo');
const { comCache } = require('./cache'); // NOVO (20/12/2026): cache por item (melhoria 4)
const desejos = require('./desejos'); // NOVO (20/12/2026): fila de desejos (ordem de serviço, Parte 1)
const buscaWeb = require('./busca'); // NOVO (20/12/2026): busca na web com fonte (ordem de serviço, Parte 2)
const { PERSONALIDADE_DIAMANTE_BOT } = require('./personalidade'); // NOVO (21/12/2026): personalidade do Diamante Bot na casa
const videoLink = require('./video-link'); // NOVO (21/12/2026): vídeo com link, caminho rápido teto 80s

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// NOVO (21/12/2026): download-youtube guarda cookies, nao e API comum.
// A IA escolhia esse item como ferramenta e o erro de cabecalho vazava
// pro grupo. Cookies so entram pela porta /download, do jeito certo.
// NOVO (24/12/2026): download-youtube-2 e a reserva de cookies da
// segunda conta, mesma trava do principal: fora das ferramentas da IA.
const ehFerramenta = (i) => i.enabled !== false && i.type !== 'ia_texto' && i.type !== 'ia_imagem' && i.alias !== 'download-youtube' && i.alias !== 'download-youtube-2' && i.alias !== 'download-instagram' && !/^apify(-\d+)?$/.test(i.alias);

// ---------- escolher itens relevantes (sem lista fixa) ----------
const PARADAS = new Set('de da do das dos em um uma uns umas me mim te manda mande mostra mostre mostrar quero queria qual quais como para por com sem que os as no na nos nas hoje agora aqui favor pode fazer faz ver'.split(' '));
function escolherItens(itens, conversa, limite = 40) {
  const tools = itens.filter(ehFerramenta);
  if (tools.length <= limite) return tools;
  const toks = norm(conversa).split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !PARADAS.has(t))
    .map((t) => { const s = t.replace(/s$/, ''); return s.length > 6 ? s.slice(0, 6) : s; });
  return tools.map((i, idx) => {
    // NOVO (20/12/2026, melhoria 6): categoria/palavras-chave/exemplo também
    // contam na hora de escolher os itens parecidos com o pedido.
    const alvo = norm([i.alias, i.description, i.categoria, (i.palavrasChave || []).join(' '), i.exemploCaminho].join(' ')); let p = 0;
    toks.forEach((t) => { if (alvo.includes(t)) p += norm(i.alias).includes(t) ? 3 : 1; });
    return { i, p, idx };
  }).sort((a, b) => b.p - a.p || a.idx - b.idx).slice(0, limite).map((x) => x.i);
}

function montarSystem(itens, total, temImagem, temBusca) { // NOVO (Parte 2): temBusca liga a ferramenta de busca na web
  const linhas = itens.map((i) => {
    const d = (i.description || '').slice(0, 220);
    // NOVO (20/12/2026, melhoria 6): categoria, palavras-chave e exemplo de
    // caminho entram compactos na linha que a IA lê. Item antigo sem os
    // campos sai igual a antes; exemplo não duplica o "Ex:" da descrição.
    const cat = i.categoria ? `|${i.categoria}` : '';
    const pal = Array.isArray(i.palavrasChave) && i.palavrasChave.length ? ` (${i.palavrasChave.slice(0, 6).join(',')})` : '';
    const ex = i.exemploCaminho && !/Ex:/i.test(d) ? ` Ex: ${i.exemploCaminho}` : '';
    return `- ${i.alias} [${i.type}${cat}]${pal}: ${d || '(sem descrição)'}${ex}${/Ex:/i.test(d) || ex ? '' : ' — base: ' + i.baseUrl}`;
  }).join('\n');
  return 'Você é o assistente da "Chave Mestra", um hub que guarda APIs e as chama com segurança. Responda sempre em português do Brasil, curto e direto.\n\n'
    + 'FERRAMENTAS: para consultar uma API cadastrada, responda SOMENTE com um bloco JSON, sem texto antes nem depois:\n'
    + '{"acao":"proxy","alias":"<apelido>","path":"/caminho?param=valor","legenda":"frase curta opcional"}\n'
    + '- "alias" tem que ser exatamente um dos apelidos da lista. Nunca invente apelidos.\n'
    + '- "path" segue o exemplo "Ex:" da descrição, trocando os valores (sempre começando com /). Pode usar "query":{"a":"b"} para parâmetros.\n'
    + '- Use "method":"POST" e "body":{...} só se a descrição pedir.\n'
    + '- Se faltar um dado (ex.: latitude/longitude de uma cidade), consulte antes outra API que forneça ou use seu conhecimento aproximado.\n'
    + '- REGRA DE OURO: NUNCA invente URL, link ou imagem markdown. Pediu foto, áudio, vídeo ou dado que uma API cadastrada cobre? Sua resposta é SÓ o JSON da ação, sem texto. Ex.: "foto de gato" -> {"acao":"proxy","alias":"gato","path":"/images/search","legenda":"Aqui está um gatinho pra você! 🐱"}\n'
    + '- O "Ex:" da descrição é só o FORMATO, nunca a resposta: os valores do exemplo (cidade, raça, título, moeda, nome) NÃO podem ser reusados quando o usuário pediu outra coisa específica. Troque pelos valores do pedido dele.\n'
    + '- Você é o tradutor do pedido: converta o termo específico do usuário pro formato que a API recebe (raça de cachorro/gato pro nome em inglês/slug, cidade pra latitude/longitude aproximadas ou consulte outra API antes, título/nome pro termo de busca, moeda pro código USD/EUR...). Pedido específico NUNCA vira pedido genérico e nunca é respondido de memória.\n'
    + '- Não peça esclarecimento quando uma API cadastrada pode tentar: monte a ação com o termo traduzido. Se a API devolver erro, aí sim explique ou tente outro caminho.\n'
    + '- Ao receber [Resultado ...], responda com os dados REAIS, curtos. Nunca invente o que não está no resultado. Se deu erro, explique em uma frase ou tente outro caminho.\n'
    + '- NUNCA despeje o JSON cru do resultado na resposta (nada de {"affirmation":...} nem campo de API). Pegue só o valor que importa, traduza pra português do Brasil se vier em outra língua e fale como gente.\n'
    + '- Se a pergunta não precisa de API (conversa, explicação), responda direto, sem JSON.\n'
    + '- SEM API: se o pedido precisa de dado atual/de fora, mídia ou consulta específica e NENHUMA API da lista serve para ele (e você não pode responder com certeza do seu conhecimento), responda SOMENTE {"acao":"sem_api"}. O pedido fica anotado na fila de desejos para o dono cadastrar a API que falta. Não use isso para conversa nem para o que você sabe responder.\n'
    + (temBusca ? '- BUSCA NA WEB: as APIs específicas da lista têm PRIORIDADE. Só quando NENHUMA delas serve e a pergunta é sobre fato atual ou desconhecido (notícia, acontecimento recente, preço/resultado de hoje, algo que você não sabe com certeza), responda SOMENTE {"acao":"busca","busca":"consulta curta de busca"}. Uma busca só. Ao receber [Resultado busca], responda em português, curto, usando SÓ o que veio no resultado e citando 2 ou 3 fontes com título + link exatamente como vieram. Nunca invente fonte nem fato. Se o resultado disser que não achou, diga que não achou. Pedido de mídia ou de dado específico sem API continua sendo {"acao":"sem_api"}, não busca.\n' : '')
    + (temBusca ? '- PESQUISA EXPLÍCITA / FATO DE AGORA: se a pessoa pede pra pesquisar/buscar/procurar/olhar na internet/web/Google, de qualquer jeito de falar ("pesquise aí", "dá uma olhada na net", "vê no Google"), ou pergunta se algo já postou/saiu/aconteceu/começou/terminou hoje ou agora, isso é OBRIGATORIAMENTE {"acao":"busca","busca":"consulta curta"}, NUNCA {"acao":"sem_api"} — mesmo que nenhuma API da lista sirva, é pra isso que a busca existe. Tire o "pesquise na internet" e fique só com o assunto na consulta. Só continua {"acao":"sem_api"} pedido de mídia/arquivo pra mandar ou dado específico de API que a busca não entrega (ex.: tábua de maré, mandar um vídeo/filme/áudio).\n' : '')
    + '- FUTEBOL: pergunta de jogo de futebol, partida, placar, rodada ou campeonato (ex.: "quais jogos de futebol tem hoje?", "qual jogo tem hoje?") é OBRIGATORIAMENTE {"acao":"proxy"} na API de futebol cadastrada (futebol-ligas ou espn-esportes). NUNCA responda jogo, tabela, horário ou canal de memória: se a API não trouxer jogo de hoje, diga que não achou jogo hoje e mostre só os próximos/últimos jogos que a API devolveu, sem inventar nenhum. "Jogo" em pergunta de hoje/agora é futebol, NUNCA API de videogame, giveaway ou jogo grátis (mmobomb, gamerpower e parecidas só quando pedirem videogame/jogo grátis explicitamente).\n'
    + '- VÍDEO: se a pessoa pede para mandar/jogar/enviar um vídeo, filme, série, anime ou novela para assistir, distinguindo um do outro: se pedirem vídeo, busca vídeo; filme, busca filme; série, busca série; anime, busca anime; novela, busca novela — inclua a palavra do tipo na busca, traduza o pedido para um termo de busca e responda só com {"acao":"video","busca":"termo de busca","legenda":"frase curta"}. O sistema busca no YouTube, baixa e entrega o arquivo de verdade. Isso vale SEMPRE que pedirem para MANDAR filme/série/anime/novela/vídeo, mesmo com ano ou gênero: nunca use API de catálogo de filmes (capa, IMDb, TMDB) para isso — catálogo é só para perguntar informação sobre um filme, não para mandar assistir.\n'
    + '- ÁUDIO/MÚSICA: se a pessoa pede para mandar/tocar uma música ou um áudio (ex.: "toca Evidências", "manda o áudio de uma música sertaneja"), traduza o pedido para um termo de busca e responda só com {"acao":"audio","busca":"termo de busca","legenda":"frase curta"}. O sistema busca no YouTube, baixa só o áudio e entrega o arquivo de verdade. Letra de música é outra coisa: se pedirem a LETRA, use a API de letras cadastrada, não esta ação.\n'
    + (temImagem ? '- CRIAR imagem: se a pessoa pede para criar/fazer/desenhar/gerar/jogar/mandar uma imagem, foto, desenho ou arte de qualquer coisa (com cor, estilo ou detalhe dela), traduza o pedido inteiro para um prompt detalhado em inglês e responda só com {"acao":"imagem","prompt":"descrição detalhada em inglês"}. Não use API de avatar, foto aleatória ou banco de fotos para criar: avatar só quando a pessoa pedir avatar/foto de perfil explicitamente; foto aleatória só quando pedir foto aleatória/paisagem genérica. Para buscar foto real de algo que uma API cobre (ex.: raça de cachorro), use a API.\n' : '- Não há gerador de imagens: não use "acao":"imagem".\n')
    + `\nAPIs CADASTRADAS (${itens.length}${total > itens.length ? ' mais parecidas de ' + total : ''}):\n` + (linhas || '(nenhuma ainda)');
}

// ---------- ação JSON dentro do texto da IA ----------
function acharAcao(texto) {
  const s = String(texto || '');
  for (let ini = s.indexOf('{'); ini !== -1; ini = s.indexOf('{', ini + 1)) {
    let prof = 0; let str = false; let esc = false;
    for (let k = ini; k < s.length; k++) {
      const c = s[k];
      if (str) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
      if (c === '"') str = true;
      else if (c === '{') prof++;
      else if (c === '}') {
        prof--;
        if (prof === 0) {
          try { const o = JSON.parse(s.slice(ini, k + 1)); if (o && typeof o === 'object' && o.acao) return { obj: o, ini, fim: k + 1 }; } catch { /* não era JSON */ }
          break;
        }
      }
    }
  }
  return null;
}
const extrairAcao = (texto) => { const a = acharAcao(texto); return a ? a.obj : null; };
function limparResposta(texto) {
  let t = String(texto || '').replace(/```(?:json)?\s*\{[\s\S]*?"acao"[\s\S]*?\}\s*```/g, '');
  for (let a = acharAcao(t); a; a = acharAcao(t)) t = t.slice(0, a.ini) + t.slice(a.fim);
  return t.trim();
}

// ---------- mídias dentro de qualquer resposta JSON ----------
function tipoPorUrl(u) {
  const p = (() => { try { return new URL(u).pathname.toLowerCase(); } catch { return ''; } })();
  if (/\.(jpe?g|png|gif|webp|bmp|svg|avif)$/.test(p)) return 'imagem';
  if (/\.(mp3|ogg|wav|m4a|opus)$/.test(p)) return 'audio';
  if (/\.(mp4|webm|mov|m4v)$/.test(p)) return 'video';
  return null;
}
const DICA_IMG = /(image|img|foto|photo|picture|thumb|avatar|poster|cover|sprite|front_default|artwork)/i;
// NOVO (20/12/2026): escudo/logo/ícone dentro de JSON de dado (ex.: jogos de
// futebol da OpenLigaDB) não é foto pedida: despejar dezenas de URLs no grupo
// era o defeito. Só entra se a pessoa pediu escudo/logo/ícone explicitamente.
const DICA_DECORACAO = /(icon|logo|badge|flag|escudo|crest|favicon)/i;
function acharMidias(corpo, opts = {}) {
  const permitirImagem = opts.permitirImagem !== false;
  const permitirDecoracao = !!opts.permitirDecoracao;
  const limiteImagem = Math.max(0, Math.min(12, opts.limiteImagem ?? 1));
  const achados = []; const vistos = new Set();
  const fila = [{ n: corpo, d: 0, k: '' }];
  for (let q = 0; q < fila.length && q < 2000; q++) {
    const { n, d, k } = fila[q];
    if (typeof n === 'string') {
      const s = n.startsWith('//') ? 'https:' + n : n;
      if (!/^https?:\/\//i.test(s) || vistos.has(s)) continue;
      const ult = k.split('.').pop();
      const tipo = tipoPorUrl(s) || (DICA_IMG.test(ult) ? 'imagem' : null);
      if (!tipo) continue;
      if (tipo === 'imagem' && !permitirImagem) continue;
      if (/\.svg($|\?)/i.test(s)) continue; // svg de escudo/logo não vira foto no WhatsApp
      if (tipo === 'imagem' && DICA_DECORACAO.test(ult) && !permitirDecoracao) continue;
      vistos.add(s);
      achados.push({ tipo, url: s, ordem: d * 10 - (/(official|artwork|large|original|full|regular|hd)/i.test(k) ? 30 : 0), q });
    } else if (n && typeof n === 'object' && d < 8) {
      for (const [kk, v] of Object.entries(n)) fila.push({ n: v, d: d + 1, k: k + '.' + kk });
    }
  }
  achados.sort((a, b) => a.ordem - b.ordem || a.q - b.q);
  const cont = { imagem: 0, audio: 0, video: 0 }; const lim = { imagem: limiteImagem, audio: 1, video: 1 };
  return achados.filter((a) => (cont[a.tipo]++ < lim[a.tipo])).map(({ tipo, url }) => ({ tipo, url }));
}
function podar(n, d = 0) {
  if (typeof n === 'string') return n.length > 400 ? n.slice(0, 400) + '…' : n;
  if (n === null || typeof n !== 'object') return n;
  if (d > 6) return '…';
  if (Array.isArray(n)) {
    const lim = d < 2 ? 8 : 4;
    const a = n.map((x) => podar(x, d + 1)).filter((x) => x !== undefined).slice(0, lim);
    if (n.length > lim) a.push(`…(+${n.length - lim} itens)`);
    return a;
  }
  const o = {}; let c = 0;
  for (const [k, v] of Object.entries(n)) {
    if (v === null || v === '' || (typeof v === 'string' && tipoPorUrl(v))) continue;
    if (typeof v === 'string' && /^https?:\/\//i.test(v) && (DICA_IMG.test(k) || DICA_DECORACAO.test(k))) continue; // URL de imagem/escudo não vai pro texto da IA copiar
    const p = podar(v, d + 1);
    if (p && typeof p === 'object' && !Object.keys(p).length) continue;
    if (++c > 40) { o['…'] = 'mais campos omitidos'; break; }
    o[k] = p;
  }
  return o;
}

// NOVO (24/12/2026, aprovado pelo dono): busca do YouTube com 5 resultados.
// Antes a casa pegava so o primeiro resultado (maxResults=1); se ele estivesse
// indisponivel para a conta/IP do Render, o pedido inteiro falhava mesmo com
// outros resultados bons logo abaixo (foi o caso da musica Digobel de Natal).
// Agora audio e video tentam baixar um por um, na ordem da busca, ate um
// funcionar. Os blocos antigos de video/audio continuam inteiros abaixo.
let ultimoBuscaYt5 = null;
async function buscarCandidatosYoutube5(itens, busca, tipo) {
  const yt = itens.find((i) => i.alias === 'youtube');
  if (!yt || !yt.apiKey) return { erro: 'API do YouTube não cadastrada.' };
  const r = await fetch(yt.baseUrl.replace(/\/+$/, '') + '/search?part=snippet&type=video&maxResults=5&q=' + encodeURIComponent(busca) + '&key=' + encodeURIComponent(yt.apiKey), { signal: AbortSignal.timeout(30000) });
  const d = await r.json().catch(() => null);
  const vistos = new Set();
  const candidatos = (Array.isArray(d?.items) ? d.items : [])
    .filter((v) => v?.id?.videoId && !vistos.has(v.id.videoId) && vistos.add(v.id.videoId))
    .slice(0, 5)
    .map((v) => ({ id: v.id.videoId, titulo: v.snippet?.title || busca }));
  ultimoBuscaYt5 = {
    em: new Date().toISOString(), tipo, busca, candidatos,
    tentativas: 0, sucessoIndice: null, sucessoId: null, sucessoTitulo: null, bytes: null, via: null,
  };
  console.warn('[busca-yt-5] tipo=' + tipo + ' candidatos=' + candidatos.length + ' ids=' + candidatos.map((c) => c.id).join(','));
  if (!candidatos.length) return { erro: tipo === 'audio' ? 'não achei música para essa busca.' : 'não achei vídeo para essa busca.' };
  return { candidatos };
}
async function executarVideoBusca5(acao, itens) {
  const busca = String(acao.busca || '').slice(0, 200);
  if (!busca) return { erro: 'faltou a "busca" do vídeo.' };
  const achado = await buscarCandidatosYoutube5(itens, busca, 'video');
  if (achado.erro) return achado;
  for (let i = 0; i < achado.candidatos.length; i++) {
    const v = achado.candidatos[i];
    ultimoBuscaYt5.tentativas = i + 1;
    const arquivo = await baixarYoutubeArquivo('https://www.youtube.com/watch?v=' + v.id).catch(() => null);
    console.warn('[busca-yt-5] video tentativa=' + (i + 1) + '/' + achado.candidatos.length + ' id=' + v.id + ' arquivo=' + (arquivo ? arquivo.tamanho + ' bytes' : 'falhou'));
    if (arquivo) {
      ultimoBuscaYt5.sucessoIndice = i + 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = 'arquivo';
      const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp4';
      return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado ' + (i + 1) + ' de ' + achado.candidatos.length + '): ' + v.titulo };
    }
  }
  for (let i = 0; i < achado.candidatos.length; i++) {
    const v = achado.candidatos[i];
    const direto = await baixarYoutube('https://www.youtube.com/watch?v=' + v.id).catch(() => '');
    console.warn('[busca-yt-5] video link-direto tentativa=' + (i + 1) + '/' + achado.candidatos.length + ' id=' + v.id + ' ok=' + !!direto);
    if (direto) {
      ultimoBuscaYt5.sucessoIndice = i + 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.via = 'link-direto';
      return { midias: [{ tipo: 'video', url: direto }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado ' + (i + 1) + ' de ' + achado.candidatos.length + '): ' + v.titulo };
    }
  }
  return { erro: 'achei o vídeo mas o download falhou agora nos primeiros resultados da busca.' };
}
async function executarAudioBusca5(acao, itens) {
  const busca = String(acao.busca || '').slice(0, 200);
  if (!busca) return { erro: 'faltou a "busca" do áudio.' };
  const achado = await buscarCandidatosYoutube5(itens, busca, 'audio');
  if (achado.erro) return achado;
  for (let i = 0; i < achado.candidatos.length; i++) {
    const v = achado.candidatos[i];
    ultimoBuscaYt5.tentativas = i + 1;
    const arquivo = await baixarYoutubeAudioArquivo('https://www.youtube.com/watch?v=' + v.id).catch(() => null);
    console.warn('[busca-yt-5] audio tentativa=' + (i + 1) + '/' + achado.candidatos.length + ' id=' + v.id + ' arquivo=' + (arquivo ? arquivo.tamanho + ' bytes' : 'falhou'));
    if (arquivo) {
      ultimoBuscaYt5.sucessoIndice = i + 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = 'arquivo';
      const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.m4a';
      return { midias: [{ tipo: 'audio', url }], pequeno: true, soMidia: true, observacao: '[Resultado audio] Áudio baixado (resultado ' + (i + 1) + ' de ' + achado.candidatos.length + '): ' + v.titulo };
    }
  }
  return { erro: 'achei a música mas o download do áudio falhou agora nos primeiros resultados da busca.' };
}

// ---------- executar a ação (proxy interno, mesma validação do /v1/proxy) ----------
async function executar(acao, itens, mensagem = '') {
  // NOVO (24/12/2026): audio/video vao pela busca com 5 resultados acima.
  if (acao.acao === 'video') return executarVideoBusca5(acao, itens);
  if (acao.acao === 'audio') return executarAudioBusca5(acao, itens);
  if (acao.acao === 'imagem') {
    const prompt = String(acao.prompt || '').slice(0, 1000);
    if (!prompt) return { erro: 'faltou o "prompt" da imagem.' };
    const r = await providers.generateImage(undefined, { prompt, size: /^\d{2,5}x\d{2,5}$/.test(acao.size || '') ? acao.size : undefined });
    let url = r.url || '';
    if (!url && r.base64) {
      const id = midiasTemp.guardar(Buffer.from(r.base64, 'base64'), r.mime);
      url = 'https://chave-mestre.onrender.com/midia/' + id;
    }
    if (!url) return { erro: 'a geração não devolveu imagem.' };
    return { midias: [{ tipo: 'imagem', url }], pequeno: true, soMidia: true, observacao: '[Resultado imagem] Imagem criada.' };
  }
  if (acao.acao === 'video') {
    const busca = String(acao.busca || '').slice(0, 200);
    if (!busca) return { erro: 'faltou a "busca" do vídeo.' };
    const yt = itens.find((i) => i.alias === 'youtube');
    if (!yt || !yt.apiKey) return { erro: 'API do YouTube não cadastrada.' };
    const r = await fetch(yt.baseUrl.replace(/\/+$/, '') + '/search?part=snippet&type=video&maxResults=1&q=' + encodeURIComponent(busca) + '&key=' + encodeURIComponent(yt.apiKey), { signal: AbortSignal.timeout(30000) });
    const d = await r.json().catch(() => null);
    const v = d?.items?.[0];
    if (!v?.id?.videoId) return { erro: 'não achei vídeo para essa busca.' };
    // NOVO (20/12/2026): baixa o arquivo de verdade e serve pelo link da própria
    // Chave Mestra. O link direto do Google é amarrado no endereço de quem pediu
    // e o bot/WhatsApp recebia 403 em arquivo grande (filme/episódio não chegava).
    // Se o download do arquivo falhar, cai no link direto de antes (nada foi tirado).
    const arquivo = await baixarYoutubeArquivo('https://www.youtube.com/watch?v=' + v.id.videoId).catch(() => null);
    if (arquivo) {
      const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp4';
      return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado: ' + (v.snippet?.title || busca) };
    }
    const direto = await baixarYoutube('https://www.youtube.com/watch?v=' + v.id.videoId);
    if (!direto) return { erro: 'achei o vídeo mas o download falhou agora.' };
    return { midias: [{ tipo: 'video', url: direto }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado: ' + (v.snippet?.title || busca) };
  }
  // NOVO (20/12/2026): áudio/música falado, igual ao vídeo mas só o áudio.
  if (acao.acao === 'audio') {
    const busca = String(acao.busca || '').slice(0, 200);
    if (!busca) return { erro: 'faltou a "busca" do áudio.' };
    const yt = itens.find((i) => i.alias === 'youtube');
    if (!yt || !yt.apiKey) return { erro: 'API do YouTube não cadastrada.' };
    const r = await fetch(yt.baseUrl.replace(/\/+$/, '') + '/search?part=snippet&type=video&maxResults=1&q=' + encodeURIComponent(busca) + '&key=' + encodeURIComponent(yt.apiKey), { signal: AbortSignal.timeout(30000) });
    const d = await r.json().catch(() => null);
    const v = d?.items?.[0];
    if (!v?.id?.videoId) return { erro: 'não achei música para essa busca.' };
    const arquivo = await baixarYoutubeAudioArquivo('https://www.youtube.com/watch?v=' + v.id.videoId).catch(() => null);
    if (!arquivo) return { erro: 'achei a música mas o download do áudio falhou agora.' };
    const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.m4a';
    return { midias: [{ tipo: 'audio', url }], pequeno: true, soMidia: true, observacao: '[Resultado audio] Áudio baixado: ' + (v.snippet?.title || busca) };
  }
  // NOVO (20/12/2026, Parte 2): busca na web pelo grupo "busca" (rodízio,
  // cota e cache de 10 min moram no lib/busca.js). Só entra quando nenhuma
  // API específica serve — quem decide isso é a IA, pela instrução acima.
  if (acao.acao === 'busca') {
    const consulta = String(acao.busca || acao.query || acao.pergunta || mensagem || '').slice(0, 300);
    if (!consulta.trim()) return { erro: 'faltou a "busca" (consulta) da busca na web.' };
    const r = await buscaWeb.buscarWeb(itens, consulta, { maxResultados: 5 });
    if (!r.ok || !r.resultados.length) return { erro: 'não achei resultado confiável na busca na web para isso.' };
    return {
      midias: [], alias: r.aliasUsado, okHttp: true, pequeno: false, fontes: r.resultados,
      observacao: '[Resultado busca — fontes reais da internet; responda em português, curto, só com o que está aqui, citando 2 ou 3 fontes com título + link exatamente como vieram] '
        + JSON.stringify({ resposta: r.resposta || undefined, fontes: r.resultados }),
    };
  }
  if (acao.acao !== 'proxy') return { erro: 'ação desconhecida: use "proxy", "imagem", "video", "audio" ou "busca".' };
  const alias = String(acao.alias || '').toLowerCase().trim();
  const item = itens.find((i) => i.alias === alias && ehFerramenta(i));
  if (!item) return { erro: `o apelido "${alias}" não existe. Use exatamente um da lista.` };
  // NOVO (Parte 2): item do grupo "busca" não vai por proxy direto (furaria
  // rodízio, cota e cache): vira a ação de busca com a consulta do corpo.
  if (buscaWeb.ehBusca(item)) {
    const corpoBusca = (acao.body && typeof acao.body === 'object') ? acao.body : {};
    return executar({ acao: 'busca', busca: corpoBusca.query || corpoBusca.q || mensagem }, itens, mensagem);
  }
  if (item.baseUrl.includes('{prompt}')) return { erro: 'esse item é um modelo de imagem; use {"acao":"imagem"}.' };
  let path = String(acao.path || '').trim();
  if (/^https?:\/\//i.test(path)) {
    if (path.startsWith(item.baseUrl)) path = path.slice(item.baseUrl.length);
    else return { erro: 'o "path" tem que ser relativo (começando com /), sem o endereço completo.' };
  }
  if (path && !path.startsWith('/')) path = '/' + path;
  if (path.startsWith('//') || path.includes('\\') || path.includes('@') || /(^|\/)\.\.(\/|$)/.test(path)) return { erro: 'caminho (path) inválido.' };
  const base = item.baseUrl.replace(/\/+$/, '');
  const url = new URL(base + path);
  if (url.origin !== new URL(base).origin) return { erro: 'caminho (path) inválido.' };
  if (acao.query && typeof acao.query === 'object') {
    for (const [k, v] of Object.entries(acao.query)) {
      if (['string', 'number', 'boolean'].includes(typeof v)) url.searchParams.set(k, String(v));
    }
  }
  const metodo = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(String(acao.method).toUpperCase()) ? String(acao.method).toUpperCase() : 'GET';
  const headers = { Accept: 'application/json, */*;q=0.5' };
  let body;
  if (acao.body !== undefined && metodo !== 'GET') { body = JSON.stringify(acao.body); headers['Content-Type'] = 'application/json'; }
  const a = applyAuth(item, url.toString(), headers); // a chave real entra aqui, nunca sai
  // NOVO (20/12/2026): cache por item — 2ª chamada igual dentro do prazo
  // responde da memória (resposta real guardada), sem chamar fora de novo.
  const r = await comCache(item, metodo, url.toString(), body, () => safeFetch(a.url, { method: metodo, headers: a.headers, body, ...((item.group === 'download' || /^download-/.test(item.alias)) ? { timeoutMs: 60000 } : {}) })); // NOVO (21/12/2026): download espera 60s, consulta comum continua 25s
  const ct = String(r.contentType || '');
  const tipoBin = ct.startsWith('image/') ? 'imagem' : ct.startsWith('audio/') ? 'audio' : ct.startsWith('video/') ? 'video' : null;
  let midias = [];
  let dados;
  if (tipoBin) {
    // Mídia binária: o próprio endereço público serve de link, só quando não
    // carrega chave (auth por query vazaria a chave no link devolvido).
    if (metodo === 'GET' && (!item.apiKey || item.authType === 'none')) midias = [{ tipo: tipoBin, url: url.toString() }];
    dados = `(conteúdo ${ct} ${midias.length ? 'com link pronto' : 'recebido'})`;
  } else if (isTextual(ct)) {
    const text = r.buf.toString('utf8');
    const json = tryJson(ct, text);
    // NOVO (20/12/2026): imagem do JSON só entra se a pessoa pediu foto/imagem
    // ou se a API é de imagem/capa (foto de gato, capa de filme). Resposta de
    // dado (jogos, clima, CEP...) vai só com o dado, sem escudo/logo solto.
    const pedido = norm(mensagem);
    const querFoto = /\b(foto|fotos|imagem|imagens|retrato|desenho|avatar|wallpaper|capa|poster|gif|figurinha|escudo|logo|icone)\b/.test(pedido);
    const apiDeImagem = item.group === 'imagem-video'
      || /(foto|imagem|avatar|capa|poster|wallpaper|gif)/.test(norm(item.alias + ' ' + String(item.description || '').split('. Ex:')[0]));
    const qtdPedida = Number((pedido.match(/\b(\d{1,2})\s+(fotos|imagens|retratos)\b/) || [])[1]) || 0;
    midias = acharMidias(json !== undefined ? json : text, {
      permitirImagem: querFoto || apiDeImagem,
      permitirDecoracao: /\b(escudo|logo|icone)\b/.test(pedido),
      limiteImagem: qtdPedida ? Math.min(qtdPedida, 12) : 1,
    });
    // YouTube: capa não é vídeo. Devolve o link de assistir de verdade.
    if (item.alias === 'youtube' && json && Array.isArray(json.items)) {
      const vids = json.items.filter((v) => v.id && v.id.videoId).slice(0, 5)
        .map((v) => ({ tipo: 'youtube', url: 'https://www.youtube.com/watch?v=' + v.id.videoId, nome: (v.snippet && v.snippet.title) || '' }));
      if (vids.length) midias = vids;
    }
    dados = json !== undefined ? JSON.stringify(podar(json)).slice(0, 6000) : text.slice(0, 3000);
    // NOVO (20/12/2026): CARD DE JOGO. Resultado de API de futebol com jogos
    // (times + horário + escudos) vira UMA imagem montada (escudo x escudo,
    // nome embaixo, horário) + texto curto. Sem jogo, texto dizendo isso.
    // Se o card falhar, segue o fluxo normal de baixo (nada foi tirado).
    if (json !== undefined && r.ok && /\b(jogo|jogos|futebol|partida|partidas|placar|rodada|campeonato|brasileirao)\b/.test(norm(mensagem))) {
      const jogos = cardJogo.extrairJogos(json);
      if (jogos.length) {
        const escolha = cardJogo.escolherJogos(jogos);
        const png = await cardJogo.montarCardPng(escolha).catch(() => null);
        if (png) {
          const id = midiasTemp.guardar(png, 'image/png');
          const url = 'https://chave-mestre.onrender.com/midia/' + id;
          const texto = cardJogo.textoJogos(escolha);
          return {
            midias: [{ tipo: 'imagem', url }],
            alias: item.alias,
            pequeno: true,
            soMidia: false,
            textoPronto: texto,
            corpo: texto,
            observacao: `[Resultado ${item.alias} — card de jogo montado] ${texto}`,
          };
        }
      }
    }
  } else dados = `(conteúdo ${ct} recebido)`;
  return {
    midias,
    alias: item.alias,
    // NOVO (20/12/2026, fila de desejos): como a API respondeu, para anotar
    // api_falhou (status de erro) ou sem_resultado (200 sem dado útil).
    okHttp: r.ok,
    statusHttp: r.status,
    vazio: r.ok && !midias.length && dadoVazio(typeof dados === 'string' ? dados : ''),
    cache: r.cache || undefined, // NOVO (20/12/2026): marca quando veio do cache
    pequeno: r.ok && dados.length < 800,
    soMidia: !!tipoBin,
    corpo: dados,
    observacao: `[Resultado ${item.alias} — status ${r.status}${r.ok ? '' : ' (ERRO)'}${midias.length ? '; ' + midias.length + ' mídia(s) com link pronto' : ''}] ${dados}`,
  };
}

// NOVO (20/12/2026, fila de desejos): a API respondeu 200 mas sem dado
// útil? (vazio, lista vazia, "não encontrado") — vira motivo sem_resultado.
function dadoVazio(dados) {
  const t = String(dados || '').trim();
  if (!t || t === '[]' || t === '{}' || t === 'null') return true;
  if (/n[aã]o (encontrado|achei)|not found|no results|sem resultados|nenhum resultado/i.test(t) && t.length < 300) return true;
  try {
    const j = JSON.parse(t);
    if (Array.isArray(j)) return j.length === 0;
    if (j && typeof j === 'object') {
      const vals = Object.values(j);
      return vals.length > 0 && vals.every((v) => v === null || v === '' || v === 0 || (Array.isArray(v) && !v.length) || (v && typeof v === 'object' && !Object.keys(v).length));
    }
  } catch { /* texto comum com conteúdo não é vazio */ }
  return false;
}

// Sem pedido gravado: quem traduz o pedido ao vivo é a IA (montarSystem),
// escolhendo a API cadastrada e montando o pedido na língua dela.

// Texto final com os links das mídias dentro: quem só lê o campo "text"
// (ex.: AutoResponder no WhatsApp) já recebe a foto junto.
function comLinks(texto, midias) {
  const urls = midias.map((m) => m.url).filter((u) => u && !texto.includes(u));
  return [texto, ...urls].filter(Boolean).join('\n');
}


// Lista COMPLETA do que pode fazer, direto do registro (sem etc, sem IA resumir)
function listaCapacidades(reg) {
  const grupos = {};
  for (const i of reg) { const g = i.group || 'outros'; (grupos[g] = grupos[g] || []).push(i); }
  const nomes = { 'publicas-gratis':'APIs públicas grátis', 'com-chave':'Com chave sua', 'filmes':'Filmes e séries', 'imagem-video':'Criar imagem e vídeo', 'outros':'Outros' };
  let out = `Tudo que eu posso fazer (${reg.length} itens cadastrados):`;
  for (const [g, itens] of Object.entries(grupos)) {
    out += `\n\n${nomes[g] || g}:`;
    for (const i of itens) out += `\n- ${i.alias}: ${String(i.description || '').split('. Ex:')[0]}`;
  }
  return out + '\n\nÉ só pedir do seu jeito.';
}
// NOVO (20/12/2026): ele escreveu "oq vc pode fazer" no grupo e a lista não
// disparou (a IA resumiu de cabeça). "oq", "o q" e "que vc" valem igual a
// "o que você" — a pessoa escreve do jeito dela, a lista sai do registro.
const querCapacidades = (t) => /(o que|oq|o q|que) (voce|vc|tu) (pode|sabe|consegue|da pra) (fazer|mandar|enviar|mostrar)|o que (da|posso) (pra )?(eu )?(fazer|pedir)|lista(r)? (tudo|suas|as|o que|oq) (funcoes|capacidades|apis|pode|voce|vc)|quais (sao )?(suas|as) (funcoes|capacidades)|suas funcoes|(o que|oq|o q) (voce|vc|tu) faz|me fala (o que|oq) (voce|vc|tu) (faz|pode fazer)/.test(norm(t));

// Lista organizada por assunto, ao vivo do registro (pedido do oficial em
// 20/12/2026): sem link de API, sem caminho técnico — só o que ele pode
// pedir, pra pessoa ler, escolher e já pedir direto na conversa.
function listaCapacidadesOrganizada(reg) {
  const temas = [
    ['🎬 Vídeo, filme, série, anime e novela', /youtube|download|baixar|video|filme|serie|anime|novela|tmdb|imdb|manga|tiktok|reels/],
    ['🎵 Música e áudio', /musica|audio|letra|radio|spotify|deezer|lastfm|som|podcast/],
    ['🖼️ Foto e imagem', /imagem|foto|avatar|wallpaper|poster|capa|gif|pollinations|agnes|horde|picsum|pixabay|unsplash|pexels/],
    ['⚽ Futebol e esportes', /futebol|esporte|espn|transfermarkt|liga|campeonato|placar|jogo de hoje/],
    ['🌦️ Clima, horário e fuso horário', /clima|tempo|chuva|horario|fuso|sol|nascer|por do sol|previsao/],
    ['📰 Notícias', /noticia|jornal|hackernews|espaco|nasa|lancamento/],
    ['💰 Dinheiro, câmbio e bolsa', /dolar|euro|cambio|bolsa|cripto|bitcoin|moeda|banco|financa|ptax/],
    ['🇧🇷 Brasil, CEP e cidades', /cep|brasil|ibge|cnpj|feriado|cidade|estado|mapa|pais/],
    ['🎮 Jogos e personagens', /jogo|pokemon|dragon|naruto|one piece|valorant|dota|minecraft|gamer|personagem|super-heroi|disney|star|harry|rick|ghibli|yugioh|digimon|hearthstone|warframe|lichess|rpg/],
    ['📚 Livros, frases e diversão', /livro|frase|citacao|piada|conselho|quiz|receita|drink|baralho|dicionario|palavra|afirmacao|chuck/],
    ['🐶 Animais e natureza', /gato|cachorro|animal|especie|natureza|inaturalist/],
    ['💻 Tecnologia e internet', /github|npm|python|docker|dns|ip|status|senha|email|url|qr|certificado|pacote|rust|php|ruby|dev/],
  ];
  const limpar = (i) => {
    let d = String(i.description || '').split(/\. Ex:|\bEx:/i)[0];
    d = d.replace(/https?:\/\/\S+/g, '').replace(/\b(GET|POST)\b\s*\S*/g, '')
      .replace(/\/[A-Za-z0-9_/{}.?=&%-]+/g, '').replace(/\s{2,}/g, ' ')
      .replace(/^[\s:;,-]+|[\s:;,-]+$/g, '');
    if (d.length > 95) d = d.slice(0, 92).trim() + '...';
    return d;
  };
  const nome = (i) => String(i.alias || '').replace(/[-_]+/g, ' ').trim();
  const porTema = new Map();
  for (const i of reg) {
    const alvo = norm([i.alias, i.description, i.type, i.group].join(' '));
    const tema = i.type === 'ia_imagem' ? '🖼️ Foto e imagem'
      : i.type === 'ia_texto' ? '💬 Conversar comigo'
      : (temas.find(([, re]) => re.test(alvo)) || ['✨ Outras coisas que eu faço'])[0];
    if (!porTema.has(tema)) porTema.set(tema, []);
    porTema.get(tema).push(i);
  }
  let out = `💎 *Tudo que eu posso fazer* (${reg.length} coisas cadastradas)\n`
    + 'É só pedir do seu jeito, falando na conversa. Exemplos: "me manda um vídeo de...", "me manda uma foto de...", "qual o fuso horário de Brasília?", "quais jogos de futebol tem hoje?"';
  for (const [tema] of [['💬 Conversar comigo'], ...temas, ['✨ Outras coisas que eu faço']]) {
    const itens = porTema.get(tema);
    if (!itens || !itens.length) continue;
    out += `\n\n*${tema}*`;
    for (const i of itens) {
      const d = limpar(i);
      out += `\n• ${nome(i)}${d ? ' — ' + d : ''}`;
    }
  }
  return out + '\n\nViu algo que quer? É só pedir aqui na conversa que eu mando. 💎';
}

// NOVO (20/12/2026): TRAVA DO FUTEBOL. Perguntaram de jogo, a IA respondeu
// de cabeça e inventou tabela do Brasileirão (e outra vez confundiu "jogo"
// com giveaway de videogame). Pedido claro de jogo de futebol nem passa pela
// IA decidir: consulta direto as APIs de futebol cadastradas, o card monta a
// resposta e, se não tiver jogo hoje, diz isso com os jogos reais que a API
// devolveu. Nada inventado, nada de videogame.
function querJogoFutebol(mensagem) {
  const t = norm(mensagem);
  if (/\b(video|assistir|baixar|download|replay)\b/.test(t)) return false; // quer o arquivo, não o placar
  const videogame = /\b(videogame|video game|giveaway|brinde|steam|playstation|xbox|nintendo|jogo do bicho|loteria|xadrez)\b/.test(t)
    || (/\bjogos?\b/.test(t) && /\b(gratis|celular|android|pc)\b/.test(t));
  if (videogame && !/\bfutebol\b/.test(t)) return false;
  if (/\b(futebol|brasileirao|bundesliga|libertadores|champions|premier league|placar|rodada|partida|partidas)\b/.test(t)) return true;
  if (/\bcampeonato\b/.test(t) && !/\b(xadrez|videogame|game)\b/.test(t)) return true;
  // "qual jogo tem hoje?", "que horas é o jogo do Flamengo?": jogo + contexto
  // de partida é futebol (videogame explícito já saiu acima).
  return /\bjogos?\b/.test(t) && /\b(hoje|agora|amanha|ontem|tem|quais|qual|quando|horas|time|times|gol|gols|campo|estadio|canal)\b/.test(t);
}
function caminhoFutebol(item, padrao) {
  const m = String(item.description || '').match(/caminho:\s*(\/[^\s,;)]+)/i);
  let p = m ? m[1] : padrao;
  p = p.replace('{liga}', 'bl1').replace(/\{[^}]+\}/g, '').replace(/\/+$/, '');
  return p && p.startsWith('/') ? p : padrao;
}
async function consultarFutebol(reg, mensagem) {
  const t = norm(mensagem);
  const querBrasil = /\b(brasil|brasileirao|serie a|serie b|copa do brasil|libertadores|flamengo|corinthians|palmeiras|sao paulo|gremio|atletico|botafogo|vasco|fluminense|santos|cruzeiro|bahia|fortaleza|paysandu|remo)\b/.test(t);
  const querAlemanha = /\b(alemanha|bundesliga|bayern|dortmund)\b/.test(t);
  const definicoes = [
    { alias: 'espn-esportes', padrao: '/soccer/bra.1/scoreboard', serve: !querAlemanha },
    { alias: 'futebol-ligas', padrao: '/getmatchdata/bl1', serve: !querBrasil },
  ];
  const resultados = [];
  for (const def of definicoes) {
    if (!def.serve) continue;
    const item = reg.find((i) => i.alias === def.alias && ehFerramenta(i));
    if (!item) continue;
    try {
      const url = item.baseUrl.replace(/\/+$/, '') + caminhoFutebol(item, def.padrao);
      const a = applyAuth(item, url, { Accept: 'application/json, */*;q=0.5' });
      const r = await safeFetch(a.url, { method: 'GET', headers: a.headers });
      if (!r.ok) continue;
      const json = tryJson(r.contentType, r.buf.toString('utf8'));
      if (json === undefined) continue;
      const jogos = cardJogo.extrairJogos(json);
      if (!jogos.length) continue;
      const escolha = cardJogo.escolherJogos(jogos);
      const prioridade = escolha.titulo === 'Jogos de hoje' ? 0 : escolha.titulo === 'Próximos jogos' ? 1 : 2;
      resultados.push({ alias: item.alias, escolha, prioridade });
    } catch { /* API fora do ar: tenta a outra, nunca inventa */ }
  }
  if (!resultados.length) {
    // NOVO (20/12/2026, fila de desejos): futebol sem jogo na API anota
    // sem_resultado (ou sem_api se nenhuma API de futebol estiver cadastrada).
    const temApiFutebol = definicoes.some((d) => reg.some((i) => i.alias === d.alias && ehFerramenta(i)));
    desejos.anotar({ pedido: mensagem, motivo: temApiFutebol ? 'sem_resultado' : 'sem_api', tentou: 'espn-esportes/futebol-ligas' });
    return { text: 'Consultei as APIs de futebol cadastradas agora e não achei jogo para mostrar. Não vou inventar tabela — tenta de novo daqui a pouco. ⚽', midias: [], aliasUsado: null };
  }
  resultados.sort((a, b) => a.prioridade - b.prioridade);
  const melhor = resultados[0];
  let texto = cardJogo.textoJogos(melhor.escolha);
  if (melhor.escolha.titulo !== 'Jogos de hoje') {
    texto = (querBrasil
      ? 'Não achei jogo de futebol brasileiro hoje na API que eu consulto.\n'
      : 'Não achei jogo de futebol hoje nas ligas que eu consulto.\n') + texto;
  }
  const midias = [];
  const png = await cardJogo.montarCardPng(melhor.escolha).catch(() => null);
  if (png) midias.push({ tipo: 'imagem', url: 'https://chave-mestre.onrender.com/midia/' + midiasTemp.guardar(png, 'image/png') });
  return { text: comLinks(texto, midias), midias, aliasUsado: melhor.alias };
}

// NOVO (20/12/2026): TRAVA DA PESQUISA, no mesmo espírito da trava do
// futebol. O dono pediu no grupo "pesquise aí na internet se o bispo Bruno
// Leonardo já postou a oração das 18:00 horas de hoje?" e a IA respondeu
// sem_api ("ainda não tenho uma API cadastrada") em vez de usar a busca na
// web recém-publicada. Pedido explícito de pesquisa (qualquer jeito de
// falar) e pergunta de fato de agora ("já postou/saiu/aconteceu...") nem
// passam pela IA decidir entre sem_api e busca: vão direto pra busca, e a
// IA só escreve a resposta com as fontes reais. Pedido de mídia/arquivo pra
// mandar continua no caminho de mídia; dado específico sem API (tábua de
// maré) continua sem_api sem gastar busca.
function querPesquisaWeb(mensagem) {
  const t = norm(mensagem).replace(/^\[[^\]]+\]:\s*/, '');
  // Pedir arquivo/mídia pra mandar é caminho de mídia, mesmo falando
  // "pesquisa" ou "já saiu" ("já saiu o filme novo, me manda ele").
  const querMidia = /\b(video|filme|serie|anime|novela|musica|audio|foto|imagem|retrato)\b/.test(t)
    && /\b(manda|mande|envia|envie|joga|jogue|baixa|baixe|toca|toque|coloca|bota)\b/.test(t);
  if (querMidia) return false;
  // Explícito: verbo de pesquisar junto de internet/web/Google/net/online,
  // em qualquer ordem, ou o verbo "pesquisar" sozinho ("pesquise aí...").
  const explicito = /\b(pesquis\w*|busc\w*|procur\w*|olh\w*|vej\w*|ve|confir\w*|chec\w*|verific\w*)\b[^.?!]{0,50}\b(internet|web|google|net|online)\b/.test(t)
    || /\b(internet|web|google)\b[^.?!]{0,50}\b(pesquis\w*|busc\w*|procur\w*|olh\w*)\b/.test(t)
    || /\b(pesquisa|pesquise|pesquisar)\b/.test(t);
  if (explicito) return true;
  // Fato de agora: pergunta se algo já aconteceu/postou/saiu.
  return /\bja\s+(postou|saiu|aconteceu|comecou|terminou|publicou|lancou|estreou|teve|foi publicado|foi postado)\b/.test(t)
    || /\b(postou|saiu|publicou|lancou)\s+(hoje|agora|ja)\b/.test(t);
}
function limparConsultaPesquisa(mensagem) {
  let q = String(mensagem || '').replace(/^\[[^\]]+\]:\s*/, '');
  q = q.replace(/\b(diamante\s*bot|bot)\b/gi, ' ');
  q = q.replace(/\b(pesquise|pesquisa|pesquisar|busque|busca|buscar|procure|procura|procurar|olhe|olha|olhar|veja|ve|confira|confere|checa|verifica)\b[^.?!]{0,30}?\b(na|no|pela|pelo)?\s*(internet|web|google|net|online)\b/gi, ' ');
  q = q.replace(/\b(na|no)\s+(internet|web|google|net)\b/gi, ' ');
  q = q.replace(/\s+/g, ' ').replace(/^[\s,;:?!.-]+|[\s,;:]+$/g, '').trim();
  return (q || String(mensagem || '')).slice(0, 300);
}
async function pesquisarWeb(reg, mensagem, opts = {}) {
  const consulta = limparConsultaPesquisa(mensagem);
  const r = await buscaWeb.buscarWeb(reg, consulta, { maxResultados: 5 });
  if (!r.ok || !r.resultados.length) {
    // Busca não achou: diz que não achou e anota sem_resultado, sem inventar.
    desejos.anotar({ pedido: mensagem, motivo: 'sem_resultado', tentou: 'busca', origem: opts.origem });
    return { text: 'Pesquisei na internet agora e não achei resultado confiável pra isso. Não vou inventar — tenta perguntar de outro jeito daqui a pouco. 🔎', midias: [], aliasUsado: null };
  }
  const fontes = r.resultados.slice(0, 3);
  let texto = ''; let provider;
  try {
    const resp = await providers.generateText(opts.provider, {
      system: PERSONALIDADE_DIAMANTE_BOT + '\n\nVocê é o assistente da "Chave Mestra". Responda sempre em português do Brasil, curto e direto, usando SÓ o resultado da busca. Nunca invente fato nem fonte.',
      prompt: `Usuário: ${mensagem}\n[Resultado busca — fontes reais da internet; responda em português, curto, só com o que está aqui, citando 2 ou 3 fontes com título + link exatamente como vieram] `
        + JSON.stringify({ resposta: r.resposta || undefined, fontes: r.resultados }) + '\nAssistente:',
      max_tokens: 900, temperature: 0,
    });
    texto = limparResposta(resp.text); provider = resp.provider;
  } catch { texto = ''; /* IA fora do ar: entrega as fontes reais mesmo assim */ }
  if (!texto) texto = String(r.resposta || '').slice(0, 600) || 'Achei isso na internet:';
  const faltando = fontes.filter((f) => !texto.includes(f.url));
  if (faltando.length) texto += '\n\nFontes:\n' + faltando.map((f) => `- ${f.titulo} — ${f.url}`).join('\n');
  return { text: texto, midias: [], aliasUsado: r.aliasUsado || 'busca', provider };
}

// NOVO (20/12/2026): mídia que a pessoa MANDA junto da pergunta (foto/áudio).
// Aceita vários formatos de entrada e normaliza para { tipo, mime, base64 }:
//   { midias: [{ tipo:'imagem'|'audio', mime, base64|dataUri }] }
//   { imagem: 'data:image/jpeg;base64,...' } / { foto: ... } / { audio: ... }
//   partes OpenAI: { type:'image_url', image_url:{ url:'data:...' } } e
//                  { type:'input_audio', input_audio:{ data, format:'mp3'|'wav' } }
// Só base64/data URI (nada de buscar URL de fora). Teto: 4 itens, ~8 MB cada.
const MIMES_ENTRADA = /^(image\/(png|jpe?g|webp|gif|heic|heif)|audio\/(mpeg|mp3|ogg|wav|x-wav|mp4|m4a|aac|opus|flac|webm)|video\/(mp4|webm|quicktime))$/i; // NOVO (21/12/2026): vídeo curto também entra
function normalizarMidiasEntrada(b) {
  if (!b || typeof b !== 'object') return [];
  const brutas = [];
  if (Array.isArray(b.midias)) brutas.push(...b.midias);
  if (Array.isArray(b.anexos)) brutas.push(...b.anexos);
  for (const campo of ['imagem', 'foto', 'audio']) if (b[campo]) brutas.push(b[campo]);
  const saida = [];
  for (const bruta of brutas.slice(0, 4)) {
    let mime = ''; let base64 = '';
    if (typeof bruta === 'string') {
      const m = bruta.match(/^data:([^;,]+);base64,(.+)$/s);
      if (m) { mime = m[1]; base64 = m[2]; }
    } else if (bruta && typeof bruta === 'object') {
      if (bruta.type === 'image_url' && bruta.image_url) {
        const m = String(bruta.image_url.url || '').match(/^data:([^;,]+);base64,(.+)$/s);
        if (m) { mime = m[1]; base64 = m[2]; }
      } else if (bruta.type === 'input_audio' && bruta.input_audio) {
        mime = bruta.input_audio.format === 'wav' ? 'audio/wav' : 'audio/mpeg';
        base64 = String(bruta.input_audio.data || '');
      } else {
        const fonte = bruta.dataUri || bruta.data_uri || bruta.url || '';
        const m = typeof fonte === 'string' && fonte.match(/^data:([^;,]+);base64,(.+)$/s);
        if (m) { mime = m[1]; base64 = m[2]; }
        else { mime = String(bruta.mime || bruta.mimetype || ''); base64 = String(bruta.base64 || bruta.data || ''); }
      }
    }
    mime = mime.toLowerCase().split(';')[0].trim();
    base64 = base64.replace(/\s/g, '');
    if (!MIMES_ENTRADA.test(mime) || !base64 || base64.length > 11 * 1024 * 1024) continue;
    saida.push({ tipo: mime.startsWith('image/') ? 'imagem' : mime.startsWith('video/') ? 'video' : 'audio', mime, base64 });
  }
  return saida;
}

async function responderChat(mensagem, opts = {}) {
  const reg = store.all().filter((i) => i.enabled !== false);
  const midiasEntrada = Array.isArray(opts.midiasEntrada) ? opts.midiasEntrada : [];
  // NOVO (Parte 2): item do grupo "busca" não entra na lista de APIs que a
  // IA escolhe (ele é a ferramenta de busca, com rodízio/cota/cache próprios).
  const ferramentas = reg.filter((i) => !buscaWeb.ehBusca(i));
  let sys = montarSystem(escolherItens(ferramentas, mensagem, 14), ferramentas.filter(ehFerramenta).length, reg.some((i) => i.type === 'ia_imagem'), buscaWeb.itensBusca(reg).length > 0);
  // NOVO (21/12/2026): personalidade completa do Diamante Bot na casa. Ela
  // manda no jeito de responder à pessoa; a parte técnica abaixo continua
  // valendo na hora de escolher API/ação, para o JSON não quebrar.
  sys = PERSONALIDADE_DIAMANTE_BOT + '\n\nREGRA TÉCNICA DA CASA: a personalidade acima manda no jeito de falar com a pessoa. Quando a instrução técnica pedir SOMENTE um bloco JSON de ação, responda só o JSON, sem conversa antes nem depois. Depois do resultado, responda à pessoa com a personalidade do Diamante Bot. As capacidades atuais da casa já incluem ouvir áudio e analisar imagem quando a mídia vem anexada.\n\n' + sys;
  // NOVO (25/12/2026, aprovado pelo dono): regra de nao inventar dado que
  // nao esta na pagina/resultado + reconhecimento do dono/criador. So
  // acrescentando: personalidade e regras tecnicas acima ficam inteiras.
  sys += '\n\n' + regraHonestaLink();
  if (ehDonoChat(mensagem, opts)) sys += '\n\n' + regraDonoChat();
  if (midiasEntrada.length) {
    const tipos = midiasEntrada.map((m) => (m.tipo === 'imagem' ? 'uma foto' : m.tipo === 'video' ? 'um vídeo' : 'um áudio')).join(' e ');
    sys += `\n\nMÍDIA ANEXADA: a pessoa mandou ${tipos} junto da pergunta e você CONSEGUE ${midiasEntrada.some((m) => m.tipo === 'imagem') ? 'enxergar a foto' : ''}${midiasEntrada.some((m) => m.tipo === 'video') ? 'assistir ao vídeo' : ''}${midiasEntrada.length > 1 ? ' e ' : ''}${midiasEntrada.some((m) => m.tipo === 'audio') ? 'ouvir o áudio' : ''}. Responda sobre o que está na mídia de verdade (descreva, transcreva, identifique), sem inventar. Só chame API cadastrada se a pergunta precisar de dado de fora além da mídia.`;
  }
  const cena = []; const midias = []; const feitas = new Set(); let legenda = ''; let aliasUsado = null;
  // NOVO (20/12/2026, fila de desejos): rastreia se o pedido foi atendido.
  // Se terminar sem sucesso, anota o motivo em segundo plano (nunca atrasa
  // nem quebra a resposta; sem conteúdo de foto/áudio, só o texto).
  let falhaDesejo = null; let sucessoApi = false; let fontesBusca = []; // NOVO (Parte 2): fontes da busca, pra garantir a citação na resposta
  const anotarDesejo = (motivo, tentou) => {
    if (!midiasEntrada.length) desejos.anotar({ pedido: mensagem, motivo, tentou, origem: opts.origem });
  };
  const juntar = (lista) => lista.forEach((m) => { if (!midias.some((x) => x.url === m.url)) midias.push(m); });

  // NOVO (21/12/2026, aprovado pelo dono): vídeo que vem com LINK vai pelo
  // caminho rápido da casa — texto do link e download em paralelo, visão
  // olha o trecho, teto total de 80s. Pedido explícito de baixar/salvar o
  // arquivo continua no caminho de download de sempre.
  if (!midiasEntrada.length) {
    const linkVideo = videoLink.detectarLinkVideo(mensagem) || videoLink.detectarLinkGeral(mensagem);
    if (linkVideo && !/\b(baixa|baixar|download|salva|salvar)\b/.test(norm(mensagem))) {
      const r = await videoLink.analisarLinkVideo({ mensagem, link: linkVideo, providers, personalidade: PERSONALIDADE_DIAMANTE_BOT + (ehDonoChat(mensagem, opts) ? '\n\n' + regraDonoChat() : '') }).catch(() => null); // NOVO (25/12/2026): dono reconhecido tambem no caminho de link
      if (r) return r;
    }
  }
  if (!midiasEntrada.length && querCapacidades(mensagem)) return { text: listaCapacidadesOrganizada(reg), midias: [], aliasUsado: null };
  if (!midiasEntrada.length && querJogoFutebol(mensagem)) return consultarFutebol(reg, mensagem); // trava: jogo só vem da API, nunca da memória da IA
  // NOVO (20/12/2026): trava da pesquisa — pedido explícito de pesquisar na
  // internet e fato de agora ("já postou...") vão direto pra busca, nunca
  // sem_api. Só com chave de busca cadastrada; sem ela, segue como hoje.
  if (!midiasEntrada.length && buscaWeb.itensBusca(reg).length && querPesquisaWeb(mensagem)) return pesquisarWeb(reg, mensagem, opts);
  const historico = Array.isArray(opts.historico) ? opts.historico.slice(-9) : [];
  const semLinks = (t) => String(t).replace(/!\[[^\]]*\]\([^)]*\)/g, '[mídia]').replace(/https?:\/\/\S+/g, '[link]');
  const hist = historico.map((m) => `${m && (m.r === 'u' || m.role === 'user') ? 'Usuário' : 'Assistente'}: ${semLinks((m && (m.t || m.text || m.content)) || '').slice(0, 600)}`).join('\n');
  const PASSOS = 3;
  for (let passo = 0; passo <= PASSOS; passo++) {
    const ultimo = passo === PASSOS;
    const prompt = [hist, `Usuário: ${mensagem}`, ...cena, ultimo ? '[Instrução] Responda agora ao usuário com o que já tem, sem JSON.' : '', 'Assistente:'].filter(Boolean).join('\n');
    // a mídia anexada vai só na 1ª chamada (a IA enxerga/ouve e decide); nos
    // passos seguintes ela já viu e trabalha com o resultado na cena.
    let r;
    try {
      r = await providers.generateText(opts.provider, { prompt, system: sys, max_tokens: 900, temperature: 0, midias: passo === 0 ? midiasEntrada : undefined });
    } catch (e) {
      anotarDesejo('ia_falhou'); // NOVO (fila de desejos): todas as IAs falharam
      throw e; // resposta continua como hoje (erro sobe para quem chamou)
    }
    const acao = ultimo ? null : extrairAcao(r.text);
    // NOVO (20/12/2026, fila de desejos): a IA disse que nenhuma API
    // cadastrada serve — anota sem_api e responde honesto, sem inventar.
    if (acao && acao.acao === 'sem_api') {
      anotarDesejo('sem_api');
      const texto = String(acao.legenda || '').slice(0, 300)
        || 'Ainda não tenho uma API cadastrada pra isso. Anotei seu pedido aqui pra gente cadastrar depois. 🙏';
      return { text: comLinks(texto, midias), midias, aliasUsado, provider: r.provider };
    }
    if (!acao) {
      // Pedido de dado/mídia que a IA tentou responder de memória ou pedindo
      // esclarecimento: uma segunda chance, obrigada a chamar a API certa
      // traduzindo o termo específico. Nada de inventar nem enrolar.
      const parecePedidoApi = /\b(foto|imagem|video|audio|clima|tempo|cep|dolar|euro|cambio|piada|letra|gato|cachorro|pokemon|feriado|frase|livro|serie|filme|cripto|bitcoin|bolsa|horario|youtube|musica|noticia|futebol|jogo|jogos|placar|partida|rodada|campeonato|brasileirao)\b/.test(norm(mensagem));
      if (parecePedidoApi && !midiasEntrada.length && !cena.length && !midias.length && passo < PASSOS) {
        cena.push('[Instrução] Esse pedido pede dado ou mídia de uma API cadastrada. Responda SOMENTE com o JSON da ação, escolhendo a API certa da lista e traduzindo o termo específico do usuário pro formato dela (não reuse os valores do exemplo). Se nenhuma API específica serve e é fato atual/desconhecido, use {"acao":"busca","busca":"consulta curta"}. Não peça esclarecimento e não responda de memória.');
        continue;
      }
      let texto = limparResposta(r.text) || legenda || (midias.length ? 'Aqui está! ✨' : 'Não consegui concluir esse pedido.');
      // NOVO (Parte 2): resposta que veio da busca sempre cita as fontes,
      // mesmo se a IA esquecer os links ao reescrever.
      if (fontesBusca.length) {
        const faltando = fontesBusca.slice(0, 3).filter((f) => !texto.includes(f.url));
        if (faltando.length) texto += '\n\nFontes:\n' + faltando.map((f) => `- ${f.titulo} — ${f.url}`).join('\n');
      }
      // NOVO (fila de desejos): terminou sem a API atender — anota o motivo.
      // Pedido de dado/mídia que nem na segunda chance virou chamada de API
      // conta como sem_api; conversa normal não anota nada.
      if (!sucessoApi && !midias.length) {
        if (falhaDesejo) anotarDesejo(falhaDesejo.motivo, falhaDesejo.tentou);
        else if (parecePedidoApi && cena.length) anotarDesejo('sem_api');
      }
      return { text: comLinks(texto, midias), midias, aliasUsado, provider: r.provider };
    }
    const sig = JSON.stringify([acao.acao, acao.alias, acao.path, acao.query, acao.prompt, acao.busca]); // NOVO (Parte 2): consulta da busca entra na assinatura
    if (feitas.has(sig)) { cena.push('[Aviso] Você já fez essa mesma consulta. Responda ao usuário com o que já tem.'); continue; }
    feitas.add(sig);
    cena.push('[Ação] ' + JSON.stringify({ acao: acao.acao, alias: acao.alias, path: acao.path, query: acao.query, prompt: acao.prompt, busca: acao.busca }));
    try {
      const ex = await executar(acao, reg, mensagem);
      if (ex.erro) {
        // NOVO (fila de desejos): classifica a falha pelo que aconteceu —
        // apelido/API que não existe é sem_api, "não achei" é sem_resultado,
        // o resto é api_falhou. Se outra tentativa der certo, não anota.
        falhaDesejo = {
          motivo: /não existe|não cadastrad/i.test(ex.erro) ? 'sem_api'
            : /não achei/i.test(ex.erro) ? 'sem_resultado' : 'api_falhou',
          tentou: acao.alias || (acao.acao === 'video' || acao.acao === 'audio' ? 'youtube' : acao.acao),
        };
        cena.push('[Erro] ' + ex.erro); continue;
      }
      // NOVO (fila de desejos): proxy com status de erro ou 200 sem dado
      // útil também é pedido não atendido (se nada der certo depois).
      if (ex.okHttp === false) falhaDesejo = { motivo: 'api_falhou', tentou: ex.alias };
      else if (ex.vazio) falhaDesejo = { motivo: 'sem_resultado', tentou: ex.alias };
      else { sucessoApi = true; falhaDesejo = null; }
      juntar(ex.midias); if (ex.alias) aliasUsado = ex.alias; if (ex.fontes && ex.fontes.length) fontesBusca = ex.fontes; // NOVO (Parte 2)
      // NOVO (20/12/2026): resultado já vem com texto pronto + mídia (card de
      // jogo): entrega direto, sem a IA reescrever nem despejar link solto.
      if (ex.textoPronto) return { text: comLinks(ex.textoPronto, midias), midias, aliasUsado };
      if (acao.legenda) legenda = String(acao.legenda).slice(0, 300);
      cena.push(ex.observacao);
      if (ex.midias.length && ex.pequeno && (legenda || ex.soMidia)) return { text: comLinks(legenda || 'Aqui está! ✨', midias), midias, aliasUsado };
    } catch (e) {
      falhaDesejo = { motivo: 'api_falhou', tentou: acao.alias || acao.acao }; // NOVO (fila de desejos)
      cena.push('[Erro] ' + e.message);
    }
  }
  // NOVO (fila de desejos): acabou os passos sem atender — anota o motivo.
  if (!sucessoApi && !midias.length) anotarDesejo(falhaDesejo ? falhaDesejo.motivo : 'sem_api', falhaDesejo && falhaDesejo.tentou);
  return { text: comLinks(legenda || 'Não consegui concluir esse pedido.', midias), midias, aliasUsado };
}

module.exports = { responderChat, extrairAcao, limparResposta, acharMidias, montarSystem, escolherItens, listaCapacidadesOrganizada, querCapacidades, querJogoFutebol, consultarFutebol, normalizarMidiasEntrada };
module.exports.querPesquisaWeb = querPesquisaWeb; // NOVO (20/12/2026): trava da pesquisa, exportada pro teste local
module.exports.ultimoBuscaYt5 = () => ultimoBuscaYt5; // NOVO (24/12/2026): diagnostico da busca com 5 resultados

// NOVO (24/12/2026, aprovado pelo dono): corte de tempo da busca de
// audio/video. Provas ao vivo: Digobel indisponivel levava 107,6s em
// fila e 130s com as contas em paralelo, acima do teto de 60-80s do
// grupo. Cada tentativa indisponivel custa ~9,5s de extracao no
// Render, entao o corte e nao tentar a toa:
// 1) antes de baixar, uma chamada videos.list (part=status) pros 5
//    candidatos: candidato com restricao regional que nao inclui os
//    Estados Unidos (de onde o servidor pede; geo-bypass BR ja provou
//    nao destravar) ou bloqueado nos Estados Unidos e pulado na hora,
//    sem gastar os ~9,5s do yt-dlp. Se a chamada falhar, ninguem e
//    pulado e a busca segue como antes;
// 2) orcamento de 55s pras tentativas da busca inteira: passou disso,
//    para de tentar candidato novo e responde o erro honesto dentro
//    do teto, em vez de deixar o grupo esperando 2 minutos.
// So acrescentando: as funcoes anteriores continuam inteiras acima;
// estas passam a valer pela troca do nome no fim do arquivo.
const ORCAMENTO_BUSCA_YT_MS = 55000;
async function buscarCandidatosYoutube5V2(itens, busca, tipo) {
  const yt = itens.find((i) => i.alias === 'youtube');
  if (!yt || !yt.apiKey) return { erro: 'API do YouTube não cadastrada.' };
  const base = yt.baseUrl.replace(/\/+$/, '');
  const r = await fetch(base + '/search?part=snippet&type=video&maxResults=5&q=' + encodeURIComponent(busca) + '&key=' + encodeURIComponent(yt.apiKey), { signal: AbortSignal.timeout(30000) });
  const d = await r.json().catch(() => null);
  const vistos = new Set();
  let candidatos = (Array.isArray(d?.items) ? d.items : [])
    .filter((v) => v?.id?.videoId && !vistos.has(v.id.videoId) && vistos.add(v.id.videoId))
    .slice(0, 5)
    .map((v) => ({ id: v.id.videoId, titulo: v.snippet?.title || busca }));
  const filtrados = [];
  if (candidatos.length) {
    try {
      const ids = candidatos.map((c) => c.id).join(',');
      const rs = await fetch(base + '/videos?part=status&id=' + encodeURIComponent(ids) + '&key=' + encodeURIComponent(yt.apiKey), { signal: AbortSignal.timeout(15000) });
      const ds = await rs.json().catch(() => null);
      const porId = new Map((Array.isArray(ds?.items) ? ds.items : []).map((v) => [v.id, v.status || {}]));
      candidatos = candidatos.filter((c) => {
        const st = porId.get(c.id);
        const rr = st && st.regionRestriction;
        if (!rr) return true;
        const allowed = Array.isArray(rr.allowed) ? rr.allowed : null;
        const blocked = Array.isArray(rr.blocked) ? rr.blocked : null;
        const foraDaqui = (allowed && !allowed.includes('US')) || (blocked && blocked.includes('US'));
        if (foraDaqui) {
          filtrados.push({ id: c.id, titulo: c.titulo, allowed: allowed ? allowed.slice(0, 10) : null, blocked: blocked ? blocked.slice(0, 10) : null });
          return false;
        }
        return true;
      });
    } catch (e) {
      console.warn('[busca-yt-5] filtro regional nao respondeu, seguindo sem filtrar: ' + String(e && e.message || e).slice(0, 120));
    }
  }
  ultimoBuscaYt5 = {
    em: new Date().toISOString(), tipo, busca, candidatos, filtradosRegionais: filtrados,
    tentativas: 0, sucessoIndice: null, sucessoId: null, sucessoTitulo: null, bytes: null, via: null,
    orcamentoMs: ORCAMENTO_BUSCA_YT_MS, estourouOrcamento: false,
  };
  console.warn('[busca-yt-5] tipo=' + tipo + ' candidatos=' + candidatos.length
    + ' filtradosRegionais=' + filtrados.length + ' ids=' + candidatos.map((c) => c.id).join(','));
  if (!candidatos.length) return { erro: tipo === 'audio' ? 'não achei música para essa busca.' : 'não achei vídeo para essa busca.' };
  return { candidatos };
}
async function executarVideoBusca5V2(acao, itens) {
  const busca = String(acao.busca || '').slice(0, 200);
  if (!busca) return { erro: 'faltou a "busca" do vídeo.' };
  const inicio = Date.now();
  const achado = await buscarCandidatosYoutube5V2(itens, busca, 'video');
  if (achado.erro) return achado;
  for (let i = 0; i < achado.candidatos.length; i++) {
    if (i > 0 && Date.now() - inicio > ORCAMENTO_BUSCA_YT_MS) {
      ultimoBuscaYt5.estourouOrcamento = true;
      console.warn('[busca-yt-5] video orcamento de tempo estourou, parando nas tentativas');
      break;
    }
    const v = achado.candidatos[i];
    ultimoBuscaYt5.tentativas = i + 1;
    const arquivo = await baixarYoutubeArquivo('https://www.youtube.com/watch?v=' + v.id).catch(() => null);
    console.warn('[busca-yt-5] video tentativa=' + (i + 1) + '/' + achado.candidatos.length + ' id=' + v.id + ' arquivo=' + (arquivo ? arquivo.tamanho + ' bytes' : 'falhou'));
    if (arquivo) {
      ultimoBuscaYt5.sucessoIndice = i + 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = 'arquivo';
      const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp4';
      return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado ' + (i + 1) + ' de ' + achado.candidatos.length + '): ' + v.titulo };
    }
  }
  if (Date.now() - inicio <= ORCAMENTO_BUSCA_YT_MS) {
    for (let i = 0; i < achado.candidatos.length; i++) {
      if (Date.now() - inicio > ORCAMENTO_BUSCA_YT_MS) { ultimoBuscaYt5.estourouOrcamento = true; break; }
      const v = achado.candidatos[i];
      const direto = await baixarYoutube('https://www.youtube.com/watch?v=' + v.id).catch(() => '');
      console.warn('[busca-yt-5] video link-direto tentativa=' + (i + 1) + '/' + achado.candidatos.length + ' id=' + v.id + ' ok=' + !!direto);
      if (direto) {
        ultimoBuscaYt5.sucessoIndice = i + 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.via = 'link-direto';
        return { midias: [{ tipo: 'video', url: direto }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado ' + (i + 1) + ' de ' + achado.candidatos.length + '): ' + v.titulo };
      }
    }
  } else {
    ultimoBuscaYt5.estourouOrcamento = true;
  }
  return { erro: 'achei o vídeo mas o download falhou agora nos primeiros resultados da busca.' };
}
async function executarAudioBusca5V2(acao, itens) {
  const busca = String(acao.busca || '').slice(0, 200);
  if (!busca) return { erro: 'faltou a "busca" do áudio.' };
  const inicio = Date.now();
  const achado = await buscarCandidatosYoutube5V2(itens, busca, 'audio');
  if (achado.erro) return achado;
  for (let i = 0; i < achado.candidatos.length; i++) {
    if (i > 0 && Date.now() - inicio > ORCAMENTO_BUSCA_YT_MS) {
      ultimoBuscaYt5.estourouOrcamento = true;
      console.warn('[busca-yt-5] audio orcamento de tempo estourou, parando nas tentativas');
      break;
    }
    const v = achado.candidatos[i];
    ultimoBuscaYt5.tentativas = i + 1;
    const arquivo = await baixarYoutubeAudioArquivo('https://www.youtube.com/watch?v=' + v.id).catch(() => null);
    console.warn('[busca-yt-5] audio tentativa=' + (i + 1) + '/' + achado.candidatos.length + ' id=' + v.id + ' arquivo=' + (arquivo ? arquivo.tamanho + ' bytes' : 'falhou'));
    if (arquivo) {
      ultimoBuscaYt5.sucessoIndice = i + 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = 'arquivo';
      const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.m4a';
      return { midias: [{ tipo: 'audio', url }], pequeno: true, soMidia: true, observacao: '[Resultado audio] Áudio baixado (resultado ' + (i + 1) + ' de ' + achado.candidatos.length + '): ' + v.titulo };
    }
  }
  return { erro: 'achei a música mas o download do áudio falhou agora nos primeiros resultados da busca.' };
}
executarVideoBusca5 = executarVideoBusca5V2;
executarAudioBusca5 = executarAudioBusca5V2;

// NOVO (25/12/2026, aprovado pelo dono): tres melhorias juntas, so
// acrescentando, sem tirar nada do que ja funciona:
// 1) REGRA DE NAO INVENTAR: no grupo ele perguntou quantos conteudos
//    tinha no acervo e o bot inventou "limite diario da API de
//    metadados" (nao existe essa API na casa, nenhum limite bateu).
//    O numero nao estava no texto da pagina (a lista carrega por
//    JavaScript) e a IA inventou desculpa em vez de falar a verdade.
// 2) CONTAR DE VERDADE: link/pergunta do acervo (painelrobo) pedindo
//    quantidade consulta a porta /api/catalogo do proprio acervo ao
//    vivo e responde o total real, com a divisao por tipo.
// 3) DONO/CRIADOR: mensagem vinda do numero dele ou do contato
//    Diamante Black e reconhecida como o chefe, dono e criador, com
//    respeito e inteligencia, sem regular o descolado com os outros.
function regraHonestaLink() {
  return 'REGRA DE NAO INVENTAR (vale sempre, em link, pagina, busca e resultado de API): '
    + 'se o dado que a pessoa pediu NAO esta no texto da pagina, no resultado ou no que voce conseguiu ver de verdade, diga honestamente que esse dado nao esta na pagina ou que voce nao conseguiu ver ele agora. '
    + 'NUNCA invente numero, quantidade, total, limite de API, limite diario, API de metadados, erro tecnico, bloqueio ou desculpa que nao aconteceu de verdade. '
    + 'So afirme que bateu limite ou que deu erro se o resultado real que voce recebeu mostrar esse limite ou esse erro. '
    + 'Pagina que carrega a lista por JavaScript pode nao mostrar a quantidade no texto: nesse caso fale isso, sem inventar o numero nem a desculpa.';
}
function regraDonoChat() {
  return 'QUEM ESTA FALANDO AGORA E O SEU DONO E CRIADOR, o chefe Diamante Black, a pessoa que te criou. '
    + 'Reconheca ele como dono/criador e trate ele com respeito de chefe: inteligente nas respostas, direto, parceiro e leal, sem desrespeitar, sem zoar ele como zoa os outros e sem ficar bajulando em toda frase. '
    + 'Pode manter seu jeito descolado com ele, do jeito de quem fala com o patrao que e parceiro. '
    + 'Isso nao regula nem limita nada com as outras pessoas: com os outros, continua o Diamante Bot descolado de sempre.';
}
// Numero do dono em pedacos (e variavel DONO_NUMERO no Render, se um dia
// ele quiser trocar sem mexer no codigo). Nao vai pro diagnostico.
function digitosDonoChat() {
  const doAmbiente = String(process.env.DONO_NUMERO || '').replace(/\D/g, '');
  if (doAmbiente.length >= 10) return doAmbiente;
  return ['3798', '4039', '016'].join('');
}
function ehDonoChat(mensagem, opts = {}) {
  const candidatos = [opts.remetente, opts.nome, opts.telefone, opts.sender, opts.participante]
    .filter((v) => v !== undefined && v !== null && String(v).trim());
  const prefixo = String(mensagem || '').match(/^\s*\[([^\]\n]{1,80})\]:/);
  if (prefixo) candidatos.push(prefixo[1]);
  const dono = digitosDonoChat();
  for (const c of candidatos) {
    const nome = norm(c).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    if (/\bdiamante\s*black\b/.test(nome) || nome === 'diamanteblack') return true;
    const digitos = String(c).replace(/\D/g, '');
    if (digitos.length >= 10 && dono && digitos.endsWith(dono)) return true;
  }
  return false;
}
let ultimoAcervoDono = null;
async function consultarTotalAcervo() {
  // Endereco fixo do proprio acervo (nada vem do usuario): fetch direto,
  // porque o safeFetch barra faixa de IP que alguns DNS devolvem.
  const r = await fetch('https://painelrobo.onrender.com/api/catalogo', {
    signal: AbortSignal.timeout(20000),
    headers: { Accept: 'application/json' },
  });
  if (!r.ok) throw new Error('acervo respondeu ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 3 * 1024 * 1024) throw new Error('catalogo grande demais');
  const d = tryJson(r.headers.get('content-type') || '', buf.toString('utf8'));
  const itens = d && Array.isArray(d.itens) ? d.itens : null;
  const total = d && Number.isFinite(Number(d.total)) ? Number(d.total) : (itens ? itens.length : null);
  if (total === null) throw new Error('catalogo sem total');
  const porTipo = {};
  if (itens) for (const i of itens) { const t = String((i && i.tipo) || 'outro'); porTipo[t] = (porTipo[t] || 0) + 1; }
  return { total, porTipo };
}
function querContagemAcervo(mensagem, opts = {}) {
  const historico = Array.isArray(opts.historico)
    ? opts.historico.map((m) => String((m && (m.t || m.text || m.content)) || '')).join('\n')
    : '';
  const contexto = String(mensagem || '') + '\n' + historico;
  const ehAcervo = /painelrobo\.onrender\.com/i.test(contexto) || /\bacervo\b/.test(norm(mensagem));
  if (!ehAcervo) return false;
  const t = norm(mensagem);
  if (/\b(visitantes?|acessos?|visualizacoes|usuarios?|downloads?|curtidas?|seguidores?)\b/.test(t)) return false;
  return /\b(quant\w+|total|conteudos?|titulos?|catalogo)\b/.test(t)
    || /\btem (la|ai|no acervo|nesse site|nessa pagina)\b/.test(t);
}
const responderChatOriginal = responderChat;
async function responderChatV2(mensagem, opts = {}) {
  if (!querContagemAcervo(mensagem, opts)) return responderChatOriginal(mensagem, opts);
  const dono = ehDonoChat(mensagem, opts);
  const abertura = dono ? 'Fala, chefe. ' : '';
  try {
    const { total, porTipo } = await consultarTotalAcervo();
    const nomes = { filme: 'filmes', serie: 'séries', anime: 'animes', novela: 'novelas' };
    const partes = Object.entries(porTipo)
      .sort((a, b) => b[1] - a[1])
      .map(([tipo, n]) => n.toLocaleString('pt-BR') + ' ' + (nomes[tipo] || tipo));
    const querSeguro = /\b(seguro|seguranca|confiavel|confianca|virus|golpe)\b/.test(norm(mensagem));
    ultimoAcervoDono = { em: new Date().toISOString(), total, porTipo, donoReconhecido: dono, via: 'api/catalogo' };
    console.warn('[acervo-total] total=' + total + ' dono=' + dono);
    return {
      text: abertura + 'Contei agora, ao vivo, na porta do próprio acervo: são *'
        + total.toLocaleString('pt-BR') + ' conteúdos*'
        + (partes.length ? ' (' + partes.join(', ') + ')' : '') + '.'
        + (querSeguro ? ' E sim, é a casa do DiamanteBot, o acervo do próprio dono, não é site de estranho.' : ''),
      midias: [], aliasUsado: 'acervo-catalogo',
    };
  } catch (e) {
    ultimoAcervoDono = { em: new Date().toISOString(), total: null, donoReconhecido: dono, via: 'api/catalogo', erro: String((e && e.message) || e).slice(0, 160) };
    console.warn('[acervo-total] falhou: ' + ultimoAcervoDono.erro);
    return {
      text: abertura + 'Tentei contar agora na porta do acervo e ela não respondeu, então não vou inventar número. Pergunta de novo daqui a pouco que eu conto de verdade.',
      midias: [], aliasUsado: 'acervo-catalogo',
    };
  }
}
module.exports.responderChat = responderChatV2;
module.exports.ehDonoChat = ehDonoChat;
module.exports.ultimoAcervoDono = () => ultimoAcervoDono;

// NOVO (28/12/2026, aprovado pelo dono): musica uma so de verdade +
// reserva KnightBot. Prova do dia: ele pediu "uma musica gospel, uma
// so, nao um CD" e a busca entregou quase so compilacao; os candidatos
// voltaram indisponiveis nas duas contas a partir do IP do Render e a
// resposta honesta levou 66s sem audio. Agora, so acrescentando:
// 1) audio busca 15 candidatos e filtra por duracao real
//    (contentDetails): musica uma so ate ~8 min, fora compilacao/CD.
//    Pedido de CD/album/completo no termo nao e filtrado, continua
//    como antes. Sem nenhum ate 8 min, aceita ate 10 min; acima
//    disso nao tenta, pra nao entregar compilacao no lugar da musica.
// 2) orcamento do yt-dlp no audio cai pra 40s, guardando tempo pra
//    reserva dentro do teto de 60-80s do grupo.
// 3) yt-dlp indisponivel nas duas contas: tenta a reserva KnightBot
//    nos candidatos de ate 10 min antes de desistir, baixando o MP3
//    pra Casa e servindo pelo /midia-arquivo dela.
// Video continua exatamente como estava. Nada apagado.
const baixarModKnight = require('./baixar');
function duracaoIsoSegundos(iso) {
  const m = String(iso || '').match(/^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return null;
  return ((+m[1] || 0) * 86400) + ((+m[2] || 0) * 3600) + ((+m[3] || 0) * 60) + (+m[4] || 0);
}
async function buscarCandidatosAudioV3(itens, busca) {
  const yt = itens.find((i) => i.alias === 'youtube');
  if (!yt || !yt.apiKey) return { erro: 'API do YouTube não cadastrada.' };
  const base = yt.baseUrl.replace(/\/+$/, '');
  const querAlbum = /\b(cd|album|completo|coletanea|discografia)\b/.test(norm(busca));
  const r = await fetch(base + '/search?part=snippet&type=video&maxResults=15&q=' + encodeURIComponent(busca) + '&key=' + encodeURIComponent(yt.apiKey), { signal: AbortSignal.timeout(30000) });
  const d = await r.json().catch(() => null);
  const vistos = new Set();
  let candidatos = (Array.isArray(d?.items) ? d.items : [])
    .filter((v) => v?.id?.videoId && !vistos.has(v.id.videoId) && vistos.add(v.id.videoId))
    .map((v) => ({ id: v.id.videoId, titulo: v.snippet?.title || busca, duracaoSeg: null }));
  const filtrados = [];
  if (candidatos.length) {
    try {
      const ids = candidatos.map((c) => c.id).join(',');
      const rs = await fetch(base + '/videos?part=status,contentDetails&id=' + encodeURIComponent(ids) + '&key=' + encodeURIComponent(yt.apiKey), { signal: AbortSignal.timeout(15000) });
      const ds = await rs.json().catch(() => null);
      const porId = new Map((Array.isArray(ds?.items) ? ds.items : []).map((v) => [v.id, v]));
      candidatos = candidatos.filter((c) => {
        const v = porId.get(c.id);
        c.duracaoSeg = duracaoIsoSegundos(v && v.contentDetails && v.contentDetails.duration);
        const rr = v && v.status && v.status.regionRestriction;
        if (rr) {
          const allowed = Array.isArray(rr.allowed) ? rr.allowed : null;
          const blocked = Array.isArray(rr.blocked) ? rr.blocked : null;
          if ((allowed && !allowed.includes('US')) || (blocked && blocked.includes('US'))) {
            filtrados.push({ id: c.id, titulo: c.titulo, motivo: 'regional' });
            return false;
          }
        }
        return true;
      });
    } catch (e) {
      console.warn('[busca-audio-v3] duracao/regional nao respondeu, seguindo sem filtrar: ' + String(e && e.message || e).slice(0, 120));
    }
  }
  if (!querAlbum) {
    const ate8 = candidatos.filter((c) => c.duracaoSeg === null || c.duracaoSeg <= 480);
    const ate10 = candidatos.filter((c) => c.duracaoSeg !== null && c.duracaoSeg > 480 && c.duracaoSeg <= 600);
    for (const c of candidatos) {
      if (c.duracaoSeg !== null && c.duracaoSeg > 600) filtrados.push({ id: c.id, titulo: c.titulo, motivo: 'compilacao ' + c.duracaoSeg + 's' });
    }
    candidatos = (ate8.length ? ate8 : ate10).slice(0, 8);
  } else {
    candidatos = candidatos.slice(0, 5);
  }
  ultimoBuscaYt5 = {
    em: new Date().toISOString(), tipo: 'audio', busca, candidatos, filtradosRegionais: filtrados,
    tentativas: 0, sucessoIndice: null, sucessoId: null, sucessoTitulo: null, bytes: null, via: null,
    orcamentoMs: 40000, estourouOrcamento: false, versao: 'audio-duracao-knightbot-2026-12-28',
  };
  console.warn('[busca-audio-v3] candidatos=' + candidatos.length + ' filtrados=' + filtrados.length
    + ' duracoes=' + candidatos.map((c) => c.duracaoSeg).join(','));
  if (!candidatos.length) return { erro: 'não achei música de uma só para essa busca, só compilação.' };
  return { candidatos, querAlbum };
}
async function executarAudioBusca5V3(acao, itens) {
  const busca = String(acao.busca || '').slice(0, 200);
  if (!busca) return { erro: 'faltou a "busca" do áudio.' };
  const inicio = Date.now();
  const achado = await buscarCandidatosAudioV3(itens, busca);
  if (achado.erro) return achado;
  for (let i = 0; i < achado.candidatos.length; i++) {
    if (i > 0 && Date.now() - inicio > 40000) {
      ultimoBuscaYt5.estourouOrcamento = true;
      console.warn('[busca-audio-v3] orcamento yt-dlp estourou, indo pra reserva');
      break;
    }
    const v = achado.candidatos[i];
    ultimoBuscaYt5.tentativas = i + 1;
    const arquivo = await baixarYoutubeAudioArquivo('https://www.youtube.com/watch?v=' + v.id).catch(() => null);
    console.warn('[busca-audio-v3] tentativa=' + (i + 1) + '/' + achado.candidatos.length + ' id=' + v.id + ' dur=' + v.duracaoSeg + ' arquivo=' + (arquivo ? arquivo.tamanho + ' bytes' : 'falhou'));
    if (arquivo) {
      ultimoBuscaYt5.sucessoIndice = i + 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = 'arquivo';
      const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.m4a';
      return { midias: [{ tipo: 'audio', url }], pequeno: true, soMidia: true, observacao: '[Resultado audio] Áudio baixado (resultado ' + (i + 1) + ' de ' + achado.candidatos.length + '): ' + v.titulo };
    }
  }
  // Reserva KnightBot: so candidato de ate 10 min (limite gratis dela).
  if (baixarModKnight.baixarAudioKnightBot) {
    for (let i = 0; i < achado.candidatos.length; i++) {
      if (Date.now() - inicio > 70000) break;
      const v = achado.candidatos[i];
      if (v.duracaoSeg !== null && v.duracaoSeg > 600) continue;
      const resto = Math.max(8000, 78000 - (Date.now() - inicio));
      const arquivo = await baixarModKnight.baixarAudioKnightBot('https://www.youtube.com/watch?v=' + v.id, Math.min(30000, resto)).catch(() => null);
      console.warn('[busca-audio-v3] knightbot tentativa=' + (i + 1) + ' id=' + v.id + ' arquivo=' + (arquivo ? arquivo.tamanho + ' bytes' : 'falhou'));
      if (arquivo) {
        ultimoBuscaYt5.sucessoIndice = i + 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = 'knightbot';
        const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp3';
        return { midias: [{ tipo: 'audio', url }], pequeno: true, soMidia: true, observacao: '[Resultado audio] Áudio baixado (resultado ' + (i + 1) + ' de ' + achado.candidatos.length + '): ' + v.titulo };
      }
    }
  }
  return { erro: 'achei a música mas o download do áudio falhou agora nos primeiros resultados da busca.' };
}
executarAudioBusca5 = executarAudioBusca5V3;
module.exports.ultimoAudioV3 = () => ultimoBuscaYt5;

// NOVO (28/12/2026, aprovado pelo dono): reserva de produtos. Prova ao
// vivo hoje: "Manda os produtos" foi pra API fake-store cadastrada e ela
// respondeu 403 com a barreira do Cloudflare ("Just a moment...") a
// partir do IP do Render, igual ao YouTube recusando video brasileiro.
// O bot so traduziu o erro real, mas nao tentou a reserva ja cadastrada
// (frases/DummyJSON, que tambem tem /products e responde 200 pela Casa).
// Agora: fake-store caiu em 403/Cloudflare, tenta frases antes de
// devolver o erro. Se a reserva tambem falhar, devolve o erro original
// honesto. So acrescentando: executar original inteiro acima, nenhum
// item desativado, fake-store continua cadastrada.
const executarOriginalProdutos = executar;
let ultimoReservaProdutos = null;
async function executarComReservaProdutos(acao, itens, mensagem = '') {
  const ex = await executarOriginalProdutos(acao, itens, mensagem);
  try {
    const alias = String((acao && acao.alias) || '').toLowerCase().trim();
    const textoErro = String((ex && (ex.observacao || ex.corpo || ex.erro)) || '');
    const caiu403 = ex && (ex.statusHttp === 403 || /just a moment|cloudflare/i.test(textoErro));
    if (!acao || acao.acao !== 'proxy' || alias !== 'fake-store' || !caiu403) return ex;
    const reserva = (itens || []).find((i) => i.alias === 'frases' && i.enabled !== false && ehFerramenta(i));
    if (!reserva) return ex;
    let path = String(acao.path || '').trim();
    if (!/^\/products(\/|\?|$)/.test(path)) path = '/products?limit=5';
    const exReserva = await executarOriginalProdutos(
      { acao: 'proxy', alias: 'frases', path, query: acao.query, legenda: acao.legenda },
      itens,
      mensagem,
    ).catch(() => null);
    ultimoReservaProdutos = {
      em: new Date().toISOString(),
      de: 'fake-store',
      statusOriginal: ex.statusHttp || null,
      para: 'frases',
      path,
      statusReserva: exReserva ? (exReserva.statusHttp || null) : null,
      ok: !!(exReserva && exReserva.okHttp && !exReserva.vazio),
      versao: 'produtos-reserva-2026-12-28',
    };
    console.warn('[produtos-reserva] fake-store status=' + ultimoReservaProdutos.statusOriginal
      + ' frases status=' + ultimoReservaProdutos.statusReserva + ' ok=' + ultimoReservaProdutos.ok);
    if (exReserva && exReserva.okHttp && !exReserva.vazio) {
      exReserva.observacao = '[Resultado produtos — a API principal caiu na barreira do Cloudflare (403) e estes dados REAIS vieram da reserva cadastrada; responda com os produtos, sem despejar JSON cru] '
        + String(exReserva.observacao || '');
      return exReserva;
    }
    return ex;
  } catch {
    return ex;
  }
}
executar = executarComReservaProdutos;
module.exports.ultimoReservaProdutos = () => ultimoReservaProdutos;

// NOVO (28/12/2026, aprovado pelo dono): reserva Apify no VIDEO
// falado, depois dos cookies. Antes: candidato brasileiro recusado
// nas duas contas = falha honesta sem video. Agora, so acrescentando
// (V2 inteira acima, audio KnightBot intocado):
// 1) cookies primeiro, orcamento de 20s pra comecar outro
//    candidato (o primeiro que anda nao e cortado no meio, e a
//    reserva provou precisar de ~47s; dois candidatos recusados
//    comeriam o prazo dela);
// 2) cookies recusaram: reserva Apify no primeiro candidato, com
//    o resto do prazo ate 78s no total (teto do grupo 60-80s),
//    360p H.264+AAC, teto por execucao e por mes na lib/baixar.js;
// 3) reserva falhou e sobrou tempo: link direto de um candidato,
//    como a V2 fazia. Candidato filtrado por regiao entra na lista
//    da reserva (ele era pulado porque o Render nao baixa, mas a
//    reserva baixa de outro endereco).
const baixarModApify = require('./baixar');
async function executarVideoBusca5V3(acao, itens) {
  const busca = String(acao.busca || '').slice(0, 200);
  if (!busca) return { erro: 'faltou a "busca" do vídeo.' };
  const inicio = Date.now();
  const achado = await buscarCandidatosYoutube5V2(itens, busca, 'video');
  const filtrados = (ultimoBuscaYt5 && ultimoBuscaYt5.filtradosRegionais) || [];
  if (achado.erro && !filtrados.length) return achado;
  const candidatos = (achado.candidatos || []).slice();
  for (const f of filtrados) {
    if (f && f.id && !candidatos.some((c) => c.id === f.id)) candidatos.push({ id: f.id, titulo: f.titulo || busca });
  }
  if (!candidatos.length) return achado;
  ultimoBuscaYt5.candidatos = candidatos;
  ultimoBuscaYt5.versao = 'video-apify-reserva-2026-12-28';
  ultimoBuscaYt5.orcamentoMs = 78000;
  const qtdCookies = (achado.candidatos || []).length;
  for (let i = 0; i < qtdCookies; i++) {
    if (i > 0 && Date.now() - inicio > 20000) {
      console.warn('[busca-video-v3] orcamento dos cookies estourou, indo pra reserva');
      break;
    }
    const v = candidatos[i];
    ultimoBuscaYt5.tentativas = i + 1;
    const arquivo = await baixarYoutubeArquivo('https://www.youtube.com/watch?v=' + v.id).catch(() => null);
    console.warn('[busca-video-v3] cookies tentativa=' + (i + 1) + '/' + candidatos.length + ' id=' + v.id + ' arquivo=' + (arquivo ? arquivo.tamanho + ' bytes' : 'falhou'));
    if (arquivo) {
      ultimoBuscaYt5.sucessoIndice = i + 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = 'arquivo';
      const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp4';
      return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado ' + (i + 1) + ' de ' + candidatos.length + '): ' + v.titulo };
    }
  }
  // Reserva Apify: primeiro candidato, com o resto do prazo do grupo.
  const resto = 78000 - (Date.now() - inicio);
  if (baixarModApify.baixarVideoApify && resto >= 25000 && candidatos.length) {
    const v = candidatos[0];
    const arquivo = await baixarModApify.baixarVideoApify('https://www.youtube.com/watch?v=' + v.id, resto, '360').catch(() => null);
    console.warn('[busca-video-v3] apify id=' + v.id + ' arquivo=' + (arquivo ? arquivo.tamanho + ' bytes' : 'falhou') + ' totalMs=' + (Date.now() - inicio));
    if (arquivo) {
      ultimoBuscaYt5.sucessoIndice = 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = 'apify';
      const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp4';
      return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado 1 de ' + candidatos.length + '): ' + v.titulo };
    }
  }
  if (Date.now() - inicio < 65000 && candidatos.length) {
    const v = candidatos[0];
    const direto = await baixarYoutube('https://www.youtube.com/watch?v=' + v.id).catch(() => '');
    console.warn('[busca-video-v3] link-direto id=' + v.id + ' ok=' + !!direto);
    if (direto) {
      ultimoBuscaYt5.sucessoIndice = 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.via = 'link-direto';
      return { midias: [{ tipo: 'video', url: direto }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado 1 de ' + candidatos.length + '): ' + v.titulo };
    }
  }
  ultimoBuscaYt5.estourouOrcamento = Date.now() - inicio > 78000;
  return { erro: 'achei o vídeo mas o download falhou agora nos primeiros resultados da busca.' };
}
executarVideoBusca5 = executarVideoBusca5V3;
module.exports.ultimoVideoV3 = () => ultimoBuscaYt5;

// NOVO (28/12/2026, pedido do dono): video falado com orcamento de
// tempo por etapa e pulo automatico, dentro do teto do grupo
// (60-80s). Linha do tempo desenhada:
//   busca ~3s -> cookies 1 candidato, teto 18s (indisponivel
//   responde em ~10s e pula direto, sem gastar a conta 2) ->
//   Apify conta 1, teto 38s (prova: Actor 21,5s + download 10,5s)
//   -> Apify conta 2/3 com o resto, se sobrar >=22s -> fim
//   honesto dentro do teto. Sem link-direto depois da reserva
//   queimada e sem 3 candidatos de cookies comendo o prazo da
//   reserva, que foi o que estourou a prova de 137,9s.
// So acrescentando: V3 inteira acima, audio KnightBot intocado.
async function executarVideoBusca5V4(acao, itens) {
  const busca = String(acao.busca || '').slice(0, 200);
  if (!busca) return { erro: 'faltou a "busca" do vídeo.' };
  const inicio = Date.now();
  const achado = await buscarCandidatosYoutube5V2(itens, busca, 'video');
  const filtrados = (ultimoBuscaYt5 && ultimoBuscaYt5.filtradosRegionais) || [];
  if (achado.erro && !filtrados.length) return achado;
  const candidatos = (achado.candidatos || []).slice();
  for (const f of filtrados) {
    if (f && f.id && !candidatos.some((c) => c.id === f.id)) candidatos.push({ id: f.id, titulo: f.titulo || busca });
  }
  if (!candidatos.length) return achado;
  ultimoBuscaYt5.candidatos = candidatos;
  ultimoBuscaYt5.versao = 'video-apify-tempos-2026-12-28';
  ultimoBuscaYt5.orcamentoMs = 78000;
  ultimoBuscaYt5.etapas = [];
  const etapa = (nome, t0, ok) => {
    ultimoBuscaYt5.etapas.push({ nome, ms: Date.now() - t0, totalMs: Date.now() - inicio, ok: !!ok });
    console.warn('[busca-video-v4] etapa=' + nome + ' ms=' + (Date.now() - t0) + ' totalMs=' + (Date.now() - inicio) + ' ok=' + !!ok);
  };
  const v = candidatos[0];
  ultimoBuscaYt5.tentativas = 1;
  // Etapa cookies: 1 candidato, teto 18s.
  let t0 = Date.now();
  const arquivoCookies = baixarModApify.baixarYoutubeArquivoComPrazo
    ? await baixarModApify.baixarYoutubeArquivoComPrazo('https://www.youtube.com/watch?v=' + v.id, 18000).catch(() => null)
    : null;
  etapa('cookies', t0, arquivoCookies);
  if (arquivoCookies) {
    ultimoBuscaYt5.sucessoIndice = 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivoCookies.tamanho; ultimoBuscaYt5.via = 'arquivo';
    const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivoCookies.id + '.mp4';
    return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado 1 de ' + candidatos.length + '): ' + v.titulo };
  }
  // Etapa reserva Apify: resto do prazo, teto 38s por conta.
  const resto = 78000 - (Date.now() - inicio);
  if (baixarModApify.baixarVideoApifyComTeto && resto >= 22000) {
    t0 = Date.now();
    const arquivo = await baixarModApify.baixarVideoApifyComTeto('https://www.youtube.com/watch?v=' + v.id, resto, 50000, '360').catch(() => null);
    etapa('apify', t0, arquivo);
    if (arquivo) {
      ultimoBuscaYt5.sucessoIndice = 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = 'apify';
      const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp4';
      return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado 1 de ' + candidatos.length + '): ' + v.titulo };
    }
  }
  ultimoBuscaYt5.estourouOrcamento = Date.now() - inicio > 78000;
  ultimoBuscaYt5.totalMs = Date.now() - inicio;
  return { erro: 'achei o vídeo mas o download falhou agora depois de tentar cookies e reserva dentro do prazo. Não tente baixar de novo nesta conversa; responda honesto em uma frase, sem inventar link.' };
}
executarVideoBusca5 = executarVideoBusca5V4;
module.exports.ultimoVideoV4 = () => ultimoBuscaYt5;

// NOVO (28/12/2026, pedido do dono, ajuste da prova): candidato
// tambem tem teto e pulo na reserva. Prova direta: 1o candidato
// da busca tomou deteccao de robo na reserva depois de 45s, outro
// candidato do mesmo video entregou em 10,6s. Entao a reserva nao
// pode gastar o prazo inteiro num candidato so: 1o teto 32s,
// falhou pula pro proximo candidato com o resto (>=22s), contas
// Apify em rodizio dentro de cada candidato. So acrescentando:
// V4 inteira acima.
async function executarVideoBusca5V5(acao, itens) {
  const busca = String(acao.busca || '').slice(0, 200);
  if (!busca) return { erro: 'faltou a "busca" do vídeo.' };
  const inicio = Date.now();
  const achado = await buscarCandidatosYoutube5V2(itens, busca, 'video');
  const filtrados = (ultimoBuscaYt5 && ultimoBuscaYt5.filtradosRegionais) || [];
  if (achado.erro && !filtrados.length) return achado;
  const candidatos = (achado.candidatos || []).slice();
  for (const f of filtrados) {
    if (f && f.id && !candidatos.some((c) => c.id === f.id)) candidatos.push({ id: f.id, titulo: f.titulo || busca });
  }
  if (!candidatos.length) return achado;
  ultimoBuscaYt5.candidatos = candidatos;
  ultimoBuscaYt5.versao = 'video-apify-tempos-v5-2026-12-28';
  ultimoBuscaYt5.orcamentoMs = 78000;
  ultimoBuscaYt5.etapas = [];
  const etapa = (nome, t0, ok) => {
    ultimoBuscaYt5.etapas.push({ nome, ms: Date.now() - t0, totalMs: Date.now() - inicio, ok: !!ok });
    console.warn('[busca-video-v4] etapa=' + nome + ' ms=' + (Date.now() - t0) + ' totalMs=' + (Date.now() - inicio) + ' ok=' + !!ok);
  };
  const v = candidatos[0];
  ultimoBuscaYt5.tentativas = 1;
  // Etapa cookies: 1 candidato, teto 18s.
  let t0 = Date.now();
  const arquivoCookies = baixarModApify.baixarYoutubeArquivoComPrazo
    ? await baixarModApify.baixarYoutubeArquivoComPrazo('https://www.youtube.com/watch?v=' + v.id, 18000).catch(() => null)
    : null;
  etapa('cookies', t0, arquivoCookies);
  if (arquivoCookies) {
    ultimoBuscaYt5.sucessoIndice = 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivoCookies.tamanho; ultimoBuscaYt5.via = 'arquivo';
    const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivoCookies.id + '.mp4';
    return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado 1 de ' + candidatos.length + '): ' + v.titulo };
  }
  // Etapa reserva Apify: candidatos um por vez com teto proprio
  // (1o teto 32s, seguintes o resto), contas em rodizio dentro de
  // cada candidato. Candidato que o YouTube barra na reserva pula
  // pro proximo se sobrar >=22s.
  for (let ci = 0; ci < Math.min(3, candidatos.length); ci++) {
    const resto = 78000 - (Date.now() - inicio);
    if (!baixarModApify.baixarVideoApifyComTeto || resto < 22000) break;
    const c = candidatos[ci];
    t0 = Date.now();
    const tetoCandidato = ci === 0 ? 32000 : resto;
    const arquivo = await baixarModApify.baixarVideoApifyComTeto('https://www.youtube.com/watch?v=' + c.id, resto, tetoCandidato, '360').catch(() => null);
    etapa('apify-candidato-' + (ci + 1), t0, arquivo);
    if (arquivo) {
      ultimoBuscaYt5.sucessoIndice = ci + 1; ultimoBuscaYt5.sucessoId = c.id; ultimoBuscaYt5.sucessoTitulo = c.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = 'apify';
      const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp4';
      return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado ' + (ci + 1) + ' de ' + candidatos.length + '): ' + c.titulo };
    }
  }
  ultimoBuscaYt5.estourouOrcamento = Date.now() - inicio > 78000;
  ultimoBuscaYt5.totalMs = Date.now() - inicio;
  return { erro: 'achei o vídeo mas o download falhou agora depois de tentar cookies e reserva dentro do prazo. Não tente baixar de novo nesta conversa; responda honesto em uma frase, sem inventar link.' };
}
executarVideoBusca5 = executarVideoBusca5V5;
module.exports.ultimoVideoV5 = () => ultimoBuscaYt5;

// NOVO (28/12/2026, aprovado pelo dono): filtro de duracao no
// VIDEO falado, igual ao que o audio ganhou hoje. Prova do dia:
// "video gospel brasileiro" trouxe 5 candidatos e 3 eram
// compilacao/CD longo; mesmo com conta viva, compilacao estoura o
// teto de US$ 0,20 por execucao da reserva (20 min) e o tempo do
// grupo. Agora, so acrescentando (V5 inteira acima):
// 1) video busca 15 candidatos e filtra por duracao real
//    (contentDetails): um so ate ~8 min primeiro, depois ate
//    10 min; acima disso e compilacao e nao tenta;
// 2) pedido de CD/album/completo/coletanea/discografia no termo
//    nao e filtrado, continua como antes; filme/episodio/
//    capitulo/novela/documentario tambem nao, porque midia e
//    como pedida e filme longo nao e compilacao;
// 3) candidato com restricao regional continua entrando na
//    reserva (a reserva baixa de outro endereco), agora com a
//    duracao junto pro filtro valer pra ele tambem;
// 4) tempos por etapa e pulo automatico da V5 ficam iguais:
//    cookies 1 candidato teto 18s -> reserva candidatos um por
//    vez (1o teto 32s, seguintes o resto), contas em rodizio
//    dentro de cada candidato, conta morta pulada na lib/baixar.js.
async function buscarCandidatosVideoV6(itens, busca) {
  const yt = itens.find((i) => i.alias === 'youtube');
  if (!yt || !yt.apiKey) return { erro: 'API do YouTube não cadastrada.' };
  const base = yt.baseUrl.replace(/\/+$/, '');
  const querLongo = /\b(cd|album|completo|completa|coletanea|discografia|filme|episodio|capitulo|novela|documentario)\b/.test(norm(busca));
  const r = await fetch(base + '/search?part=snippet&type=video&maxResults=15&q=' + encodeURIComponent(busca) + '&key=' + encodeURIComponent(yt.apiKey), { signal: AbortSignal.timeout(30000) });
  const d = await r.json().catch(() => null);
  const vistos = new Set();
  let todos = (Array.isArray(d?.items) ? d.items : [])
    .filter((v) => v?.id?.videoId && !vistos.has(v.id.videoId) && vistos.add(v.id.videoId))
    .map((v) => ({ id: v.id.videoId, titulo: v.snippet?.title || busca, duracaoSeg: null, regional: false }));
  const filtrados = [];
  if (todos.length) {
    try {
      const ids = todos.map((c) => c.id).join(',');
      const rs = await fetch(base + '/videos?part=status,contentDetails&id=' + encodeURIComponent(ids) + '&key=' + encodeURIComponent(yt.apiKey), { signal: AbortSignal.timeout(15000) });
      const ds = await rs.json().catch(() => null);
      const porId = new Map((Array.isArray(ds?.items) ? ds.items : []).map((v) => [v.id, v]));
      for (const c of todos) {
        const v = porId.get(c.id);
        c.duracaoSeg = duracaoIsoSegundos(v && v.contentDetails && v.contentDetails.duration);
        const rr = v && v.status && v.status.regionRestriction;
        if (rr) {
          const allowed = Array.isArray(rr.allowed) ? rr.allowed : null;
          const blocked = Array.isArray(rr.blocked) ? rr.blocked : null;
          if ((allowed && !allowed.includes('US')) || (blocked && blocked.includes('US'))) c.regional = true;
        }
      }
    } catch (e) {
      console.warn('[busca-video-v6] duracao/regional nao respondeu, seguindo sem filtrar: ' + String(e && e.message || e).slice(0, 120));
    }
  }
  let candidatos;
  if (querLongo) {
    candidatos = todos.slice(0, 5);
  } else {
    const ate8 = todos.filter((c) => c.duracaoSeg === null || c.duracaoSeg <= 480);
    const ate10 = todos.filter((c) => c.duracaoSeg !== null && c.duracaoSeg > 480 && c.duracaoSeg <= 600);
    for (const c of todos) {
      if (c.duracaoSeg !== null && c.duracaoSeg > 600) filtrados.push({ id: c.id, titulo: c.titulo, duracaoSeg: c.duracaoSeg, motivo: 'compilacao ' + c.duracaoSeg + 's' });
    }
    candidatos = ate8.concat(ate10).slice(0, 8);
  }
  ultimoBuscaYt5 = {
    em: new Date().toISOString(), tipo: 'video', busca, candidatos,
    filtradosRegionais: todos.filter((c) => c.regional).map((c) => ({ id: c.id, titulo: c.titulo, duracaoSeg: c.duracaoSeg })),
    filtradosDuracao: filtrados, querLongo,
    tentativas: 0, sucessoIndice: null, sucessoId: null, sucessoTitulo: null, bytes: null, via: null,
    orcamentoMs: 78000, estourouOrcamento: false, versao: 'video-duracao-conta-morta-2026-12-28',
  };
  console.warn('[busca-video-v6] candidatos=' + candidatos.length + ' filtradosDuracao=' + filtrados.length
    + ' querLongo=' + querLongo + ' duracoes=' + candidatos.map((c) => c.duracaoSeg).join(','));
  if (!candidatos.length) return { erro: 'não achei vídeo de um só para essa busca, só compilação longa.' };
  return { candidatos, querLongo };
}
async function executarVideoBusca5V6(acao, itens) {
  const busca = String(acao.busca || '').slice(0, 200);
  if (!busca) return { erro: 'faltou a "busca" do vídeo.' };
  const inicio = Date.now();
  const achado = await buscarCandidatosVideoV6(itens, busca);
  if (achado.erro) return achado;
  const candidatos = achado.candidatos;
  ultimoBuscaYt5.etapas = [];
  const etapa = (nome, t0, ok) => {
    ultimoBuscaYt5.etapas.push({ nome, ms: Date.now() - t0, totalMs: Date.now() - inicio, ok: !!ok });
    console.warn('[busca-video-v6] etapa=' + nome + ' ms=' + (Date.now() - t0) + ' totalMs=' + (Date.now() - inicio) + ' ok=' + !!ok);
  };
  // Etapa cookies: primeiro candidato que nao e regional (regional
  // o Render ja provou nao baixar; ele espera a reserva).
  const v = candidatos.find((c) => !c.regional) || candidatos[0];
  ultimoBuscaYt5.tentativas = 1;
  let t0 = Date.now();
  const arquivoCookies = (!v.regional && baixarModApify.baixarYoutubeArquivoComPrazo)
    ? await baixarModApify.baixarYoutubeArquivoComPrazo('https://www.youtube.com/watch?v=' + v.id, 18000).catch(() => null)
    : null;
  etapa('cookies', t0, arquivoCookies);
  if (arquivoCookies) {
    ultimoBuscaYt5.sucessoIndice = candidatos.indexOf(v) + 1; ultimoBuscaYt5.sucessoId = v.id; ultimoBuscaYt5.sucessoTitulo = v.titulo; ultimoBuscaYt5.bytes = arquivoCookies.tamanho; ultimoBuscaYt5.via = 'arquivo';
    const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivoCookies.id + '.mp4';
    return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado ' + (candidatos.indexOf(v) + 1) + ' de ' + candidatos.length + '): ' + v.titulo };
  }
  // Etapa reserva Apify: candidatos um por vez com teto proprio,
  // contas vivas em rodizio dentro de cada candidato.
  for (let ci = 0; ci < Math.min(3, candidatos.length); ci++) {
    const resto = 78000 - (Date.now() - inicio);
    if (!baixarModApify.baixarVideoApifyComTeto || resto < 22000) break;
    const c = candidatos[ci];
    t0 = Date.now();
    const tetoCandidato = ci === 0 ? 32000 : resto;
    const arquivo = await baixarModApify.baixarVideoApifyComTeto('https://www.youtube.com/watch?v=' + c.id, resto, tetoCandidato, '360').catch(() => null);
    etapa('apify-candidato-' + (ci + 1), t0, arquivo);
    if (arquivo) {
      ultimoBuscaYt5.sucessoIndice = ci + 1; ultimoBuscaYt5.sucessoId = c.id; ultimoBuscaYt5.sucessoTitulo = c.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = 'apify';
      const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp4';
      return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado ' + (ci + 1) + ' de ' + candidatos.length + '): ' + c.titulo };
    }
    // Reserva sem conta viva: nao adianta tentar outro candidato.
    const ult = baixarModApify.ultimoApify ? baixarModApify.ultimoApify() : null;
    if (ult && /marcadas mortas|nenhuma conta/.test(String(ult.erro || ''))) break;
  }
  ultimoBuscaYt5.estourouOrcamento = Date.now() - inicio > 78000;
  ultimoBuscaYt5.totalMs = Date.now() - inicio;
  return { erro: 'achei o vídeo mas o download falhou agora depois de tentar cookies e reserva dentro do prazo. Não tente baixar de novo nesta conversa; responda honesto em uma frase, sem inventar link.' };
}
executarVideoBusca5 = executarVideoBusca5V6;
module.exports.ultimoVideoV6 = () => ultimoBuscaYt5;

// NOVO (28/12/2026, prova do dono no grupo as 18:05): o video
// falado tentava cookies em UM candidato so. Se esse candidato
// falhava rapido (indisponivel/erro de extracao em ~9s) e a
// reserva estava sem conta viva, desistia com ~60s de orcamento
// sobrando, sem tentar o proximo candidato pelos cookies. A prova
// da Turquesa passou porque o 1o candidato baixou; a do dono
// falhou em 15,3s porque o 1o candidato caiu rapido. Agora, so
// acrescentando (V6 inteira acima): cookies tentam ate 3
// candidatos nao regionais, um por vez, com pulo automatico,
// enquanto restar orcamento de verdade (>=28s pros seguintes);
// depois a reserva Apify entra igual a V6. Tempos por etapa e
// teto de 78s ficam iguais.
async function executarVideoBusca5V7(acao, itens) {
  const busca = String(acao.busca || '').slice(0, 200);
  if (!busca) return { erro: 'faltou a "busca" do vídeo.' };
  const inicio = Date.now();
  const achado = await buscarCandidatosVideoV6(itens, busca);
  if (achado.erro) return achado;
  const candidatos = achado.candidatos;
  ultimoBuscaYt5.etapas = [];
  ultimoBuscaYt5.versao = 'video-cookies-candidatos-v7-2026-12-28';
  const etapa = (nome, t0, ok) => {
    ultimoBuscaYt5.etapas.push({ nome, ms: Date.now() - t0, totalMs: Date.now() - inicio, ok: !!ok });
    console.warn('[busca-video-v7] etapa=' + nome + ' ms=' + (Date.now() - t0) + ' totalMs=' + (Date.now() - inicio) + ' ok=' + !!ok);
  };
  const sucesso = (c, arquivo, via) => {
    ultimoBuscaYt5.sucessoIndice = candidatos.indexOf(c) + 1; ultimoBuscaYt5.sucessoId = c.id; ultimoBuscaYt5.sucessoTitulo = c.titulo; ultimoBuscaYt5.bytes = arquivo.tamanho; ultimoBuscaYt5.via = via;
    ultimoBuscaYt5.totalMs = Date.now() - inicio;
    const url = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp4';
    return { midias: [{ tipo: 'video', url }], pequeno: true, soMidia: true, observacao: '[Resultado video] Vídeo baixado (resultado ' + (candidatos.indexOf(c) + 1) + ' de ' + candidatos.length + '): ' + c.titulo };
  };
  // Etapa cookies: ate 3 candidatos nao regionais, pulo automatico
  // quando um falha rapido; seguinte so entra com resto >= 28s.
  const naoRegionais = candidatos.filter((c) => !c.regional).slice(0, 3);
  const filaCookies = naoRegionais.length ? naoRegionais : candidatos.slice(0, 1);
  for (let ci = 0; ci < filaCookies.length; ci++) {
    const resto = 78000 - (Date.now() - inicio);
    if (ci > 0 && resto < 28000) break;
    const c = filaCookies[ci];
    if (c.regional) continue;
    ultimoBuscaYt5.tentativas = ci + 1;
    const t0 = Date.now();
    const arquivo = baixarModApify.baixarYoutubeArquivoComPrazo
      ? await baixarModApify.baixarYoutubeArquivoComPrazo('https://www.youtube.com/watch?v=' + c.id, 18000).catch(() => null)
      : null;
    etapa('cookies-candidato-' + (ci + 1), t0, arquivo);
    if (arquivo) return sucesso(c, arquivo, 'arquivo');
  }
  // Etapa reserva Apify: igual a V6, candidatos um por vez.
  for (let ci = 0; ci < Math.min(3, candidatos.length); ci++) {
    const resto = 78000 - (Date.now() - inicio);
    if (!baixarModApify.baixarVideoApifyComTeto || resto < 22000) break;
    const c = candidatos[ci];
    const t0 = Date.now();
    const tetoCandidato = ci === 0 ? 32000 : resto;
    const arquivo = await baixarModApify.baixarVideoApifyComTeto('https://www.youtube.com/watch?v=' + c.id, resto, tetoCandidato, '360').catch(() => null);
    etapa('apify-candidato-' + (ci + 1), t0, arquivo);
    if (arquivo) return sucesso(c, arquivo, 'apify');
    const ult = baixarModApify.ultimoApify ? baixarModApify.ultimoApify() : null;
    if (ult && /marcadas mortas|nenhuma conta/.test(String(ult.erro || ''))) break;
  }
  ultimoBuscaYt5.estourouOrcamento = Date.now() - inicio > 78000;
  ultimoBuscaYt5.totalMs = Date.now() - inicio;
  return { erro: 'achei o vídeo mas o download falhou agora depois de tentar cookies e reserva dentro do prazo. Não tente baixar de novo nesta conversa; responda honesto em uma frase, sem inventar link.' };
}
executarVideoBusca5 = executarVideoBusca5V7;
module.exports.ultimoVideoV7 = () => ultimoBuscaYt5;
