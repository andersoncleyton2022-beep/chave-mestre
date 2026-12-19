'use strict';
// Porta única de conversa (POST /v1/chat): a mesma inteligência do Chat IA do
// painel, mas no servidor. Quem chama (AutoResponder, outro projeto) manda só
// a mensagem + a Chave Mestra; aqui dentro a IA decide, chama a API cadastrada
// certa pelo proxy interno e devolve texto pronto + mídias reais.
// Sem isto, /v1/ai sozinho só conversa: ele NÃO chama as APIs cadastradas.
const store = require('./store');
const providers = require('./providers');
const { safeFetch, isTextual, tryJson } = require('./http');
const { applyAuth } = require('./items');

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const ehFerramenta = (i) => i.enabled !== false && i.type !== 'ia_texto' && i.type !== 'ia_imagem';

// ---------- escolher itens relevantes (sem lista fixa) ----------
const PARADAS = new Set('de da do das dos em um uma uns umas me mim te manda mande mostra mostre mostrar quero queria qual quais como para por com sem que os as no na nos nas hoje agora aqui favor pode fazer faz ver'.split(' '));
function escolherItens(itens, conversa, limite = 40) {
  const tools = itens.filter(ehFerramenta);
  if (tools.length <= limite) return tools;
  const toks = norm(conversa).split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !PARADAS.has(t))
    .map((t) => { const s = t.replace(/s$/, ''); return s.length > 6 ? s.slice(0, 6) : s; });
  return tools.map((i, idx) => {
    const alvo = norm(i.alias + ' ' + (i.description || '')); let p = 0;
    toks.forEach((t) => { if (alvo.includes(t)) p += norm(i.alias).includes(t) ? 3 : 1; });
    return { i, p, idx };
  }).sort((a, b) => b.p - a.p || a.idx - b.idx).slice(0, limite).map((x) => x.i);
}

function montarSystem(itens, total, temImagem) {
  const linhas = itens.map((i) => {
    const d = (i.description || '').slice(0, 220);
    return `- ${i.alias} [${i.type}]: ${d || '(sem descrição)'}${/Ex:/i.test(d) ? '' : ' — base: ' + i.baseUrl}`;
  }).join('\n');
  return 'Você é o assistente da "Chave Mestra", um hub que guarda APIs e as chama com segurança. Responda sempre em português do Brasil, curto e direto.\n\n'
    + 'FERRAMENTAS: para consultar uma API cadastrada, responda SOMENTE com um bloco JSON, sem texto antes nem depois:\n'
    + '{"acao":"proxy","alias":"<apelido>","path":"/caminho?param=valor","legenda":"frase curta opcional"}\n'
    + '- "alias" tem que ser exatamente um dos apelidos da lista. Nunca invente apelidos.\n'
    + '- "path" segue o exemplo "Ex:" da descrição, trocando os valores (sempre começando com /). Pode usar "query":{"a":"b"} para parâmetros.\n'
    + '- Use "method":"POST" e "body":{...} só se a descrição pedir.\n'
    + '- Se faltar um dado (ex.: latitude/longitude de uma cidade), consulte antes outra API que forneça ou use seu conhecimento aproximado.\n'
    + '- REGRA DE OURO: NUNCA invente URL, link ou imagem markdown. Pediu foto, áudio, vídeo ou dado que uma API cadastrada cobre? Sua resposta é SÓ o JSON da ação, sem texto. Ex.: "foto de gato" -> {"acao":"proxy","alias":"gato","path":"/images/search","legenda":"Aqui está um gatinho pra você! 🐱"}\n'
    + '- Ao receber [Resultado ...], responda com os dados REAIS, curtos. Nunca invente o que não está no resultado. Se deu erro, explique em uma frase ou tente outro caminho.\n'
    + '- Se a pergunta não precisa de API (conversa, explicação), responda direto, sem JSON.\n'
    + (temImagem ? '- Para CRIAR uma imagem nova que as APIs não têm (ex.: "desenhe um dragão azul"), responda só com {"acao":"imagem","prompt":"descrição detalhada em inglês"}. Para foto de algo que uma API de fotos cobre, use a API.\n' : '- Não há gerador de imagens: não use "acao":"imagem".\n')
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
function acharMidias(corpo) {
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
      vistos.add(s);
      achados.push({ tipo, url: s, ordem: d * 10 - (/(official|artwork|large|original|full|regular|hd)/i.test(k) ? 30 : 0), q });
    } else if (n && typeof n === 'object' && d < 8) {
      for (const [kk, v] of Object.entries(n)) fila.push({ n: v, d: d + 1, k: k + '.' + kk });
    }
  }
  achados.sort((a, b) => a.ordem - b.ordem || a.q - b.q);
  const cont = { imagem: 0, audio: 0, video: 0 }; const lim = { imagem: 12, audio: 2, video: 2 };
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
    const p = podar(v, d + 1);
    if (p && typeof p === 'object' && !Object.keys(p).length) continue;
    if (++c > 40) { o['…'] = 'mais campos omitidos'; break; }
    o[k] = p;
  }
  return o;
}

// ---------- executar a ação (proxy interno, mesma validação do /v1/proxy) ----------
async function executar(acao, itens) {
  if (acao.acao === 'imagem') {
    const prompt = String(acao.prompt || '').slice(0, 1000);
    if (!prompt) return { erro: 'faltou o "prompt" da imagem.' };
    const r = await providers.generateImage(undefined, { prompt, size: /^\d{2,5}x\d{2,5}$/.test(acao.size || '') ? acao.size : undefined });
    const url = r.url || '';
    if (!url) return { erro: 'a geração não devolveu uma URL de imagem (veio em base64).' };
    return { midias: [{ tipo: 'imagem', url }], pequeno: true, soMidia: true, observacao: '[Resultado imagem] Imagem criada.' };
  }
  if (acao.acao !== 'proxy') return { erro: 'ação desconhecida: use "proxy" ou "imagem".' };
  const alias = String(acao.alias || '').toLowerCase().trim();
  const item = itens.find((i) => i.alias === alias && ehFerramenta(i));
  if (!item) return { erro: `o apelido "${alias}" não existe. Use exatamente um da lista.` };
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
  const r = await safeFetch(a.url, { method: metodo, headers: a.headers, body });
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
    midias = acharMidias(json !== undefined ? json : text);
    // YouTube: capa não é vídeo. Devolve o link de assistir de verdade.
    if (item.alias === 'youtube' && json && Array.isArray(json.items)) {
      const vids = json.items.filter((v) => v.id && v.id.videoId).slice(0, 5)
        .map((v) => ({ tipo: 'youtube', url: 'https://www.youtube.com/watch?v=' + v.id.videoId, nome: (v.snippet && v.snippet.title) || '' }));
      if (vids.length) midias = vids;
    }
    dados = json !== undefined ? JSON.stringify(podar(json)).slice(0, 6000) : text.slice(0, 3000);
  } else dados = `(conteúdo ${ct} recebido)`;
  return {
    midias,
    alias: item.alias,
    pequeno: r.ok && dados.length < 800,
    soMidia: !!tipoBin,
    corpo: dados,
    observacao: `[Resultado ${item.alias} — status ${r.status}${r.ok ? '' : ' (ERRO)'}${midias.length ? '; ' + midias.length + ' mídia(s) com link pronto' : ''}] ${dados}`,
  };
}

// Atalho direto e REAL: pedido claro que casa com um item vai direto pra API,
// sem depender da IA decidir (mesma regra do painel).
function atalhoDireto(texto, reg) {
  const t = ' ' + norm(texto) + ' ';
  const nums = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10 };
  let qtd = 1;
  const mNum = t.match(/\b(\d{1,2})\b/); if (mNum) qtd = Math.min(12, parseInt(mNum[1], 10));
  else for (const [palavra, n] of Object.entries(nums)) if (t.includes(' ' + palavra + ' ')) { qtd = n; break; }
  const sinonimos = { dolar: 'cambio', euro: 'cambio', tempo: 'clima', paisagem: 'imagens', floresta: 'imagens', natureza: 'imagens', feriado: 'feriados', frase: 'frases', pais: 'paises', livro: 'livros', serie: 'series', filme: 'series' };

  // CEP: número ou cidade -> consulta real no ViaCEP, IA não inventa
  if (t.includes(' cep ')) {
    const dig = t.replace(/\D/g, '');
    if (dig.length >= 8) return { acao: 'proxy', alias: 'cep', path: '/ws/' + dig.slice(0, 8) + '/json/', legenda: '' };
    const estados = { bahia:'BA', 'sao paulo':'SP', 'rio de janeiro':'RJ', 'minas gerais':'MG', parana:'PR', 'rio grande do sul':'RS', pernambuco:'PE', ceara:'CE', para:'PA', 'santa catarina':'SC', goias:'GO', maranhao:'MA', paraiba:'PB', amazonas:'AM', 'espirito santo':'ES', 'mato grosso':'MT', 'rio grande do norte':'RN', alagoas:'AL', piaui:'PI', 'distrito federal':'DF', 'mato grosso do sul':'MS', sergipe:'SE', rondonia:'RO', tocantins:'TO', acre:'AC', amapa:'AP', roraima:'RR' };
    let resto = norm(texto).replace(/[^a-z0-9 ]/g, ' ').replace(/.*cep/, '').replace(/\b(de|da|do|qual|e|o)\b/g, ' ').trim();
    let uf = '';
    for (const [nome, sigla] of Object.entries(estados)) if (resto.endsWith(nome)) { uf = sigla; resto = resto.slice(0, -nome.length).trim(); break; }
    const mUf = resto.match(/\b([a-z]{2})$/); if (!uf && mUf) { uf = mUf[1].toUpperCase(); resto = resto.slice(0, -2).trim(); }
    if (resto && uf) return { acao: 'proxy', alias: 'cep', path: '/ws/' + uf + '/' + encodeURIComponent(resto) + '/centro/json/', legenda: '' };
  }
  let alvo = null;
  // Pediu YouTube explicitamente? É vídeo, não foto do assunto.
  if (t.includes(' youtube ')) {
    const yt = reg.find((i) => i.alias === 'youtube');
    if (yt) {
      const q = norm(texto).replace(/youtube/g, '').replace(/\b(busca|buscar|procura|video|videos|manda|mande|mim|me|quero|um|uma|de|do|da|no|na|canal)\b/g, ' ').trim() || 'gato';
      return { acao: 'proxy', alias: 'youtube', path: '/search?part=snippet&q=' + encodeURIComponent(q) + '&type=video&maxResults=3', legenda: 'Aqui estão os vídeos! ▶️' };
    }
  }
  for (const item of reg) {
    if (!ehFerramenta(item)) continue;
    const partes = norm(item.alias).split(/[^a-z0-9]+/).filter(Boolean);
    if (partes.some((p) => t.includes(' ' + p + ' ') || t.includes(' ' + p + 's '))) { alvo = item; break; }
  }
  if (!alvo) for (const [palavra, alias] of Object.entries(sinonimos)) {
    if (t.includes(' ' + palavra + ' ') || t.includes(' ' + palavra + 's ')) { alvo = reg.find((i) => i.alias === alias && ehFerramenta(i)); if (alvo) break; }
  }
  if (!alvo) return null;
  const querMidia = /foto|imagem|imagens|audio|video|manda|mande|mostra|mostre|quero|ver\b/.test(t);
  const querDado = /clima|tempo|dolar|euro|cambio|cep|feriado|frase|horario|hora|ip\b|pokemon|pais|livro|serie|cripto|bitcoin|bolsa|acao|selic/.test(t);
  if (!querMidia && !querDado) return null;
  const mEx = String(alvo.description || '').match(/Ex:\s*(\/\S+)/);
  let path = mEx ? mEx[1] : '';
  if (alvo.alias === 'piada') path = '/joke/Any?safe-mode&lang=pt';
  if (alvo.alias === 'gato' && qtd > 1) path = '/images/search?limit=' + qtd;
  if (alvo.alias === 'cachorro') {
      const racas = { 'pastor alemao':'german', 'golden':'retriever/golden', 'labrador':'labrador', 'pug':'pug', 'husky':'husky', 'poodle':'poodle', 'bulldog':'bulldog/french', 'beagle':'beagle', 'dalmata':'dalmatian', 'chihuahua':'chihuahua', 'rottweiler':'rottweiler', 'doberman':'doberman', 'boxer':'boxer', 'corgi':'corgi/cardigan', 'shiba':'shiba', 'akita':'akita', 'pinscher':'pinscher/miniature', 'salsicha':'dachshund', 'vira lata':'mix', 'pitbull':'pitbull', 'labradoodle':'labradoodle', 'border collie':'collie/border', 'sao bernardo':'stbernard', 'galgo':'greyhound/italian', 'maltes':'maltese', 'yorkshire':'terrier/yorkshire', 'shih tzu':'shihtzu', 'lhasa':'lhasa', 'spitz':'pomeranian', 'lulu':'pomeranian', 'samoyeda':'samoyed', 'dogo':'dane/great' };
      for (const [nome, slug] of Object.entries(racas)) if (t.includes(nome)) { path = '/breed/' + slug + '/images/random' + (qtd > 1 ? '/' + qtd : ''); break; }
    }
  if (alvo.alias === 'cachorro' && qtd > 1) path = '/breeds/image/random/' + qtd;
  if (alvo.alias === 'imagens') path = '/seed/' + Math.floor(Math.random() * 1e9) + '/800/600';
  if (alvo.alias === 'cep') { const cep = t.replace(/\D/g, '').slice(0, 8); if (cep.length === 8) path = '/ws/' + cep + '/json/'; }
  return { acao: 'proxy', alias: alvo.alias, path, legenda: querMidia ? 'Aqui está! ✨' : '' };
}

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
const querCapacidades = (t) => /o que (voce|vc) (pode|sabe) fazer|lista(r)? (tudo|suas|as) (funcoes|capacidades|apis)|quais (sao )?(suas|as) (funcoes|capacidades)/.test(norm(t));

async function responderChat(mensagem, opts = {}) {
  const reg = store.all().filter((i) => i.enabled !== false);
  const sys = montarSystem(escolherItens(reg, mensagem), reg.filter(ehFerramenta).length, reg.some((i) => i.type === 'ia_imagem'));
  const cena = []; const midias = []; const feitas = new Set(); let legenda = ''; let aliasUsado = null;
  const juntar = (lista) => lista.forEach((m) => { if (!midias.some((x) => x.url === m.url)) midias.push(m); });

  if (querCapacidades(mensagem)) return { text: listaCapacidades(reg), midias: [], aliasUsado: null };
  const atalho = atalhoDireto(mensagem, reg);
  if (atalho) {
    try {
      const ex = await executar(atalho, reg);
      if (!ex.erro) {
        juntar(ex.midias); aliasUsado = ex.alias || atalho.alias;
        if (ex.midias.length) return { text: comLinks(atalho.legenda || 'Aqui está! ✨', midias), midias, aliasUsado };
        if (atalho.alias === 'cep') {
          try {
            const j = JSON.parse(ex.corpo); const r = Array.isArray(j) ? j[0] : j;
            if (r && r.cep) return { text: `CEP ${r.cep} — ${r.localidade}/${r.uf}${r.logradouro ? ', ' + r.logradouro : ''}${r.bairro ? ', ' + r.bairro : ''} (DDD ${r.ddd})`, midias, aliasUsado };
          } catch { /* segue pra IA resumir */ }
        }
        cena.push(ex.observacao); // dado real: a IA só resume
      }
    } catch { /* cai pro caminho normal com a IA */ }
  }
  const historico = Array.isArray(opts.historico) ? opts.historico.slice(-9) : [];
  const semLinks = (t) => String(t).replace(/!\[[^\]]*\]\([^)]*\)/g, '[mídia]').replace(/https?:\/\/\S+/g, '[link]');
  const hist = historico.map((m) => `${m && (m.r === 'u' || m.role === 'user') ? 'Usuário' : 'Assistente'}: ${semLinks((m && (m.t || m.text || m.content)) || '').slice(0, 600)}`).join('\n');
  const PASSOS = 3;
  for (let passo = 0; passo <= PASSOS; passo++) {
    const ultimo = passo === PASSOS;
    const prompt = [hist, `Usuário: ${mensagem}`, ...cena, ultimo ? '[Instrução] Responda agora ao usuário com o que já tem, sem JSON.' : '', 'Assistente:'].filter(Boolean).join('\n');
    const r = await providers.generateText(opts.provider, { prompt, system: sys, max_tokens: 900, temperature: 0.3 });
    const acao = ultimo ? null : extrairAcao(r.text);
    if (!acao) {
      const texto = limparResposta(r.text) || legenda || (midias.length ? 'Aqui está! ✨' : 'Não consegui concluir esse pedido.');
      return { text: comLinks(texto, midias), midias, aliasUsado, provider: r.provider };
    }
    const sig = JSON.stringify([acao.acao, acao.alias, acao.path, acao.query, acao.prompt]);
    if (feitas.has(sig)) { cena.push('[Aviso] Você já fez essa mesma consulta. Responda ao usuário com o que já tem.'); continue; }
    feitas.add(sig);
    cena.push('[Ação] ' + JSON.stringify({ acao: acao.acao, alias: acao.alias, path: acao.path, query: acao.query, prompt: acao.prompt }));
    try {
      const ex = await executar(acao, reg);
      if (ex.erro) { cena.push('[Erro] ' + ex.erro); continue; }
      juntar(ex.midias); if (ex.alias) aliasUsado = ex.alias;
      if (acao.legenda) legenda = String(acao.legenda).slice(0, 300);
      cena.push(ex.observacao);
      if (ex.midias.length && ex.pequeno && (legenda || ex.soMidia)) return { text: comLinks(legenda || 'Aqui está! ✨', midias), midias, aliasUsado };
    } catch (e) { cena.push('[Erro] ' + e.message); }
  }
  return { text: comLinks(legenda || 'Não consegui concluir esse pedido.', midias), midias, aliasUsado };
}

module.exports = { responderChat, atalhoDireto, extrairAcao, limparResposta, acharMidias, montarSystem, escolherItens };
