'use strict';
// NOVO (20/12/2026): documentação da casa (melhoria 7).
// GET /docs — página simples (celular primeiro) explicando casa/porta/chave
// e cada porta, com exemplos prontos SEM nenhuma chave real.
// GET /v1/capacidades — JSON ao vivo do registro: total, categorias com
// contagem e lista resumida (alias + categoria + palavras-chave), sem
// nenhuma chave de item no retorno. A rota fica em routes/v1.js.

// As portas da casa, num lugar só: a página /docs e o /v1/capacidades
// leem daqui, então as duas nunca contam histórias diferentes.
const PORTAS = [
  {
    metodo: 'POST', caminho: '/v1/chat', chave: 'master-ou-filha',
    titulo: 'Porta única (a principal)',
    descricao: 'Você manda o pedido do jeito que fala ("me manda um vídeo de gato", "qual o clima em Salvador?") e a IA da casa traduz, chama a API cadastrada certa e devolve { text, midias } já com os links. É a porta do bot e de qualquer projeto novo.',
    corpo: '{ "prompt": "me manda um vídeo de gato engraçado" }',
  },
  {
    metodo: 'POST', caminho: '/v1/ai', chave: 'master-ou-filha',
    titulo: 'Só conversa com a IA',
    descricao: 'Pergunta e resposta de texto, sem chamar API nenhuma. Aceita foto/áudio anexado (midias, imagem, foto ou audio em data URI): quem responde é a IA multimodal, que enxerga a foto e ouve o áudio.',
    corpo: '{ "prompt": "explique o que é um buraco negro em 2 frases" }',
  },
  {
    metodo: 'POST', caminho: '/v1/image', chave: 'master-ou-filha',
    titulo: 'Criar imagem',
    descricao: 'Gera uma imagem a partir da descrição, revezando entre as IAs de imagem cadastradas.',
    corpo: '{ "prompt": "um robô azul segurando uma chave dourada" }',
  },
  {
    metodo: 'POST', caminho: '/v1/chat/completions', chave: 'master-ou-filha',
    titulo: 'Formato OpenAI (pra plugar em painel de bot)',
    descricao: 'Pra projeto que aceita "Minha IA (própria)" com URL base + chave: URL base é a casa + /v1 e a chave é a MASTER_KEY. Conversa de grupo no formato "[Nome]: mensagem" usa a casa inteira (IA + APIs); o resto é conversa pura com a IA.',
    corpo: '{ "model": "chave-mestra", "messages": [{ "role": "user", "content": "oi" }] }',
  },
  {
    metodo: 'POST', caminho: '/v1/proxy', chave: 'master-ou-filha',
    titulo: 'Chamar uma API cadastrada pelo apelido',
    descricao: 'Você diz o alias e o caminho; a casa coloca a chave real daquela API por dentro (você nunca vê a chave) e devolve a resposta. Veja os apelidos em GET /v1/registry ou GET /v1/capacidades.',
    corpo: '{ "alias": "cep", "path": "/ws/44340000/json/" }',
  },
  {
    metodo: 'GET', caminho: '/v1/registry', chave: 'master-ou-filha',
    titulo: 'Lista dos itens cadastrados',
    descricao: 'Todos os itens ativos com apelido, tipo, grupo, modelo e descrição. Nunca mostra chave (só uma dica mascarada).',
    corpo: null,
  },
  {
    metodo: 'GET', caminho: '/v1/capacidades', chave: 'master',
    titulo: 'O que a casa sabe fazer (resumo ao vivo)',
    descricao: 'Total de itens, categorias com contagem, lista resumida por categoria (alias + palavras-chave) e as portas disponíveis. É a rota pra um projeto novo se descobrir sozinho. Só a MASTER_KEY abre.',
    corpo: null,
  },
  {
    metodo: 'GET', caminho: '/download?url=LINK&apikey=SUA_MASTER_KEY', chave: 'master',
    titulo: 'Baixar mídia de um link',
    descricao: 'Recebe um link (YouTube, TikTok, X e outros) e devolve { url } com o arquivo direto, pronto pro bot mandar como mídia de verdade.',
    corpo: null,
  },
  {
    metodo: 'GET', caminho: '/admin/historico?limite=50', chave: 'master',
    titulo: 'Histórico de chamadas (últimos 7 dias)',
    descricao: 'Quem chamou, qual IA respondeu, quanto demorou, se caiu na reserva e por quê. Guardado no Mongo, não some quando o servidor reinicia. Só a MASTER_KEY abre.',
    corpo: null,
  },
  {
    metodo: 'GET', caminho: '/admin/robo/status', chave: 'master',
    titulo: 'Status do robô testador',
    descricao: 'Última rodada de testes dos itens, falhas seguidas, quem foi desativado e a regra dos protegidos (o item dos cookies do YouTube o robô nunca desliga). Só a MASTER_KEY abre.',
    corpo: null,
  },
  {
    // NOVO (20/12/2026, ordem de serviço Parte 2): cota da busca na web.
    metodo: 'GET', caminho: '/admin/busca/uso', chave: 'master',
    titulo: 'Cota da busca na web',
    descricao: 'Quanto cada chave do grupo "busca" (Tavily/Serper/Exa) já gastou do limite grátis neste mês, com aviso quando alguma passa de 90% — a busca pula pra próxima sozinha. Pergunta atual sem API específica é respondida com fontes (título + link) pelo /v1/chat. Só a MASTER_KEY abre.',
    corpo: null,
  },
];

// Resumo ao vivo do registro, sem segredo nenhum: só alias, tipo,
// categoria e palavras-chave dos itens ativos, agrupados por categoria.
function resumoCapacidades(itens) {
  const todos = Array.isArray(itens) ? itens : [];
  const ativos = todos.filter((i) => i && i.enabled !== false);
  const categorias = {};
  for (const i of ativos) {
    const cat = String(i.categoria || '').trim() || 'outras';
    if (!categorias[cat]) categorias[cat] = { total: 0, itens: [] };
    categorias[cat].total++;
    categorias[cat].itens.push({
      alias: i.alias,
      tipo: i.type,
      categoria: cat,
      palavrasChave: Array.isArray(i.palavrasChave) ? i.palavrasChave : [],
    });
  }
  for (const cat of Object.values(categorias)) cat.itens.sort((a, b) => a.alias.localeCompare(b.alias));
  const ordenadas = {};
  for (const nome of Object.keys(categorias).sort()) ordenadas[nome] = categorias[nome];
  return {
    ok: true,
    casa: 'Chave Mestra',
    total: ativos.length,
    desativados: todos.length - ativos.length,
    categorias: ordenadas,
    portas: PORTAS.map((p) => ({ metodo: p.metodo, caminho: p.caminho, chave: p.chave, titulo: p.titulo })),
    comoChamar: 'Mande a MASTER_KEY no header x-master-key ou em Authorization: Bearer SUA_MASTER_KEY. Veja os exemplos em GET /docs.',
  };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Endereço da casa pros exemplos: o host de quem abriu a página, se for
// um host normal; senão o endereço conhecido. Nunca entra chave aqui.
function casaDe(host) {
  const h = String(host || '').trim().toLowerCase();
  return /^[a-z0-9.-]+(:\d+)?$/.test(h) ? 'https://' + h : 'https://chave-mestre.onrender.com';
}

function paginaDocs(host) {
  const casa = casaDe(host);
  const portasHtml = PORTAS.map((p) => `
    <div class="card">
      <h2><code>${esc(p.metodo)} ${esc(p.caminho)}</code></h2>
      <p><strong>${esc(p.titulo)}</strong> <span class="badge">${p.chave === 'master' ? 'só MASTER_KEY' : 'MASTER_KEY ou chave-filha'}</span></p>
      <p>${esc(p.descricao)}</p>
      ${p.corpo ? `<p class="muted small-text">Corpo do pedido:</p><pre><code>${esc(p.corpo)}</code></pre>` : ''}
    </div>`).join('\n');

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0b0d12">
<title>Chave Mestra — documentação</title>
<link rel="icon" href="/icons/icon-192.png">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<div class="wrap md">
  <h1>🔑 Chave Mestra — documentação</h1>
  <p class="muted">A casa central das APIs e IAs do oficial. Qualquer projeto chama com <strong>uma chave só</strong> e a casa resolve o resto.</p>

  <div class="card">
    <h2>🏠 A casa, a porta e a chave</h2>
    <p><strong>🏠 Casa</strong> = o endereço do servidor: <code>${esc(casa)}</code></p>
    <p><strong>🚪 Porta</strong> = o caminho que você chama, tipo <code>/v1/chat</code>. Cada porta faz uma coisa (lista abaixo).</p>
    <p><strong>🔑 Chave</strong> = a sua <strong>MASTER_KEY</strong>. Ela vai no cabeçalho do pedido, de um destes dois jeitos:</p>
    <pre><code>x-master-key: SUA_MASTER_KEY</code></pre>
    <pre><code>Authorization: Bearer SUA_MASTER_KEY</code></pre>
    <p>As outras chaves (das IAs e APIs cadastradas) moram <em>dentro</em> da casa: seu projeto nunca precisa delas, nem vê elas.</p>
    <p class="muted small-text">Projeto novo? Comece por <code>GET /v1/capacidades</code> pra descobrir o que a casa sabe fazer, e use <code>POST /v1/chat</code> pra pedir qualquer coisa falando normal.</p>
  </div>

  <div class="card">
    <h2>Exemplo pronto — curl</h2>
    <pre><code>curl -X POST ${esc(casa)}/v1/chat \\
  -H "x-master-key: SUA_MASTER_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"prompt":"qual o clima em Salvador hoje?"}'</code></pre>
    <h2>Exemplo pronto — fetch (JavaScript)</h2>
    <pre><code>const r = await fetch("${esc(casa)}/v1/chat", {
  method: "POST",
  headers: {
    "x-master-key": "SUA_MASTER_KEY",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ prompt: "me manda um vídeo de gato" }),
});
const dados = await r.json();
console.log(dados.text, dados.midias);</code></pre>
    <p class="muted small-text">Troque <code>SUA_MASTER_KEY</code> pela sua chave de verdade só no seu projeto — nunca cole a chave de verdade numa página pública.</p>
  </div>

  <h1>🚪 As portas</h1>
${portasHtml}

  <div class="card">
    <h2>Regras da casa</h2>
    <p>• Só caminho grátis, sem cartão e sem CNPJ.<br>
    • Nada simulado, nada gravado: pedido ao vivo, resposta real da API.<br>
    • A IA só traduz o seu pedido pra língua da API — ela não inventa link nem resposta.<br>
    • Se uma IA cansar ou bater o limite, o porteiro (rodízio) chama a próxima da fila sozinho.</p>
    <p class="muted small-text">Painel da casa: <a href="/">${esc(casa)}/</a> · Saúde do servidor: <a href="/health">/health</a></p>
  </div>
</div>
</body>
</html>`;
}

module.exports = { PORTAS, resumoCapacidades, paginaDocs };
