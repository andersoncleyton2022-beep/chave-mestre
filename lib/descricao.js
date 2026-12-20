'use strict';
// NOVO (20/12/2026, melhoria 6): descrição rica dos itens — categoria,
// palavras-chave e exemplo de caminho, pra IA escolher a API certa entre
// os 207. Tudo aqui só COMPLETA campo vazio a partir do que o item já tem
// (apelido, tipo, grupo, descrição-manual): nunca apaga nem reescreve
// descrição nenhuma. Item antigo sem os campos continua como está.

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Categorias curtas (mesmos assuntos da lista "o que posso fazer").
const CATEGORIAS = [
  ['download', /download|baixar|yt-dlp|tiktok|reels/],
  ['video', /youtube|video|filme|serie|anime|novela|tmdb|imdb|manga|dailymotion/],
  ['musica', /musica|audio|letra|radio|podcast|deezer|itunes|somafm|audius|mixcloud/],
  ['imagem', /imagem|foto|avatar|wallpaper|poster|capa|gif|picsum|pixabay|unsplash|pexels|icone|bandeira/],
  ['futebol', /futebol|esporte|espn|transfermarkt|liga|campeonato|placar|formula ?1/],
  ['clima', /clima|chuva|horario|fuso|nascer|previsao|terremoto|mare|qualidade do ar/],
  ['noticias', /noticia|jornal|hacker ?news|nasa|espaco|lancamento|iss|exoplaneta/],
  ['dinheiro', /dolar|euro|cambio|bolsa|cripto|bitcoin|moeda|banco|financa|ptax|fipe/],
  ['brasil', /cep|brasil|ibge|cnpj|feriado|cidade|estado|mapa|pais|universidade/],
  ['jogos', /jogo|pokemon|dragon|naruto|one piece|valorant|dota|minecraft|gamer|personagem|disney|star|ghibli|yugioh|digimon|hearthstone|warframe|lichess|rpg|xadrez|super-heroi/],
  ['livros', /livro|frase|citacao|piada|conselho|quiz|receita|drink|baralho|dicionario|palavra|poesia|afirmacao|chuck|kanye|estoico/],
  ['animais', /gato|cachorro|animal|especie|natureza|inaturalist|raposa|pato/],
  ['tecnologia', /github|npm|python|docker|dns|status|senha|email|certificado|pacote|rust|php|ruby|dev|cve|ssl|dominio|url|qr/],
];

function inferirCategoria(item) {
  const i = item || {};
  if (i.type === 'ia_texto') return 'ia-texto';
  if (i.type === 'ia_imagem') return 'ia-imagem';
  const alvo = norm([i.alias, i.description, i.group].join(' '));
  if (/^1min/.test(norm(i.alias)) || /ia de texto|chat com ia/.test(alvo)) return 'ia-texto'; // reserva 1min.AI
  if (/criar imagem|gerar imagem|cria imagem/.test(alvo)) return 'imagem';
  const achou = CATEGORIAS.find(([, re]) => re.test(alvo));
  return achou ? achou[0] : 'outras';
}

// Exemplo de caminho que já mora na descrição-manual ("Ex: /caminho?x=1").
function extrairExemplo(item) {
  const d = String((item && item.description) || '');
  const m = d.match(/\bEx:\s*(\/[^\s,;)]+)/i) || d.match(/\bcaminho:\s*(\/[^\s,;)]+)/i);
  return m ? m[1].replace(/\.$/, '').slice(0, 200) : '';
}

const PARADAS = new Set(('de da do das dos em um uma uns umas para por com sem que os as no na nos nas ao aos e ou '
  + 'api publico publica gratis gratuita servico dados consulta busca buscar retorna devolve lista mostra '
  + 'exemplo caminho get post json http https www com br etc via pela pelo pra pro seu sua').split(' '));

// Palavras-chave a partir do apelido + descrição (sem o exemplo de caminho).
function extrairPalavrasChave(item, max = 6) {
  const i = item || {};
  const texto = norm([String(i.alias || '').replace(/[-_]+/g, ' '),
    String(i.description || '').split(/\bEx:|\bcaminho:/i)[0]].join(' '));
  const vistas = new Set();
  const out = [];
  for (const t of texto.split(/[^a-z0-9]+/)) {
    if (t.length < 3 || PARADAS.has(t) || /^\d+$/.test(t) || vistas.has(t)) continue;
    vistas.add(t);
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

// Só os campos que estão VAZIOS no item, já preenchidos por inferência.
// Campo que o dono já preencheu nunca é tocado.
function completarDescricao(item) {
  const i = item || {};
  const out = {};
  if (!String(i.categoria || '').trim()) out.categoria = inferirCategoria(i);
  if (!Array.isArray(i.palavrasChave) || !i.palavrasChave.length) {
    const p = extrairPalavrasChave(i);
    if (p.length) out.palavrasChave = p;
  }
  if (!String(i.exemploCaminho || '').trim()) {
    const e = extrairExemplo(i);
    if (e) out.exemploCaminho = e;
  }
  return out;
}

// Plano de preenchimento em massa (sem escrever nada): quantos itens
// ganhariam campo novo e exemplos do que seria preenchido.
function planejarPreenchimento(itens, maxExemplos = 8) {
  const lista = Array.isArray(itens) ? itens : [];
  const exemplos = [];
  let preencher = 0;
  const porCampo = { categoria: 0, palavrasChave: 0, exemploCaminho: 0 };
  for (const i of lista) {
    const novos = completarDescricao(i);
    const campos = Object.keys(novos);
    if (!campos.length) continue;
    preencher++;
    campos.forEach((c) => { porCampo[c]++; });
    if (exemplos.length < maxExemplos) exemplos.push({ alias: i.alias, novos });
  }
  return { total: lista.length, preencher, jaCompletos: lista.length - preencher, porCampo, exemplos };
}

module.exports = { CATEGORIAS, inferirCategoria, extrairExemplo, extrairPalavrasChave, completarDescricao, planejarPreenchimento };
