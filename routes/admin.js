'use strict';
// Rotas do painel (só a Chave Mestra entra aqui).
const express = require('express');
const store = require('../lib/store');
const { detect, testItem } = require('../lib/detect');
const { sanitizeItem, publicItem, normalizeAlias } = require('../lib/items');
const { optString } = require('../lib/validate');
const { ApiError } = require('../lib/errors');
const backup = require('../lib/backup'); // NOVO (melhoria 8): backup com desfazer, ver lib/backup.js
const desejos = require('../lib/desejos'); // NOVO (ordem de serviço, Parte 1): fila de desejos, ver lib/desejos.js
const buscaWeb = require('../lib/busca'); // NOVO (ordem de serviço, Parte 2): busca na web, ver lib/busca.js

const router = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

async function mapLimit(arr, limit, fn) {
  const out = new Array(arr.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, arr.length) }, async () => {
    while (i < arr.length) { const idx = i++; out[idx] = await fn(arr[idx], idx); }
  }));
  return out;
}

function uniqueAlias(base) {
  let a = normalizeAlias(base) || 'item';
  if (a.startsWith('env-')) a = a.slice(4) || 'item';
  let n = 2;
  const root = a;
  while (store.get(a)) a = `${root}-${n++}`;
  return a;
}

router.get('/ping', (req, res) => res.json({ ok: true }));
router.get('/stats', (req, res) => res.json({ ok: true, ...store.stats() }));

router.get('/items', (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  let list = store.all();
  if (q) list = list.filter((i) => [i.alias, i.group, i.description, i.baseUrl, i.type, i.format].join(' ').toLowerCase().includes(q));
  list.sort((a, b) => a.alias.localeCompare(b.alias));
  const off = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const lim = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  res.json({ ok: true, total: list.length, itens: list.slice(off, off + lim).map(publicItem) });
});

router.get('/items/:alias', (req, res) => {
  const it = store.get(normalizeAlias(req.params.alias));
  if (!it) throw new ApiError(404, 'Item não encontrado.', 'nao_encontrado');
  res.json({ ok: true, item: publicItem(it) });
});

// Cria ou edita. Se a chave vier vazia numa edição, a chave antiga é mantida.
router.put('/items/:alias', wrap(async (req, res) => {
  const alias = normalizeAlias(req.params.alias);
  if (store.get(alias) && !store.getEditable(alias)) throw new ApiError(409, 'Esse item vem das variáveis de ambiente e só pode ser mudado no Render.', 'somente_leitura');
  const item = sanitizeItem({ ...req.body, alias }, store.getEditable(alias));
  // NOVO (melhoria 8): guarda a versão anterior antes de salvar, pra desfazer.
  const anterior = store.getEditable(alias) || null;
  await backup.guardar(alias, anterior ? 'editado' : 'criado', anterior);
  await store.upsert(item);
  // NOVO (fila de desejos): API nova pode resolver pedido anotado — sugere
  // os desejos abertos parecidos para o dono marcar "Já cadastrei".
  const desejosParecidos = anterior ? [] : await desejos.parecidosComItem(item);
  res.json({ ok: true, item: publicItem(item), ...(desejosParecidos.length ? { desejosParecidos } : {}) });
}));

router.delete('/items/:alias', wrap(async (req, res) => {
  const alias = normalizeAlias(req.params.alias);
  if (store.get(alias) && !store.getEditable(alias)) throw new ApiError(409, 'Esse item vem das variáveis de ambiente e só pode ser removido no Render.', 'somente_leitura');
  // NOVO (melhoria 8): guarda o item antes de apagar, pra desfazer se foi engano.
  const anterior = store.getEditable(alias) || null;
  if (anterior) await backup.guardar(alias, 'apagado', anterior);
  if (!(await store.remove(alias))) throw new ApiError(404, 'Item não encontrado.', 'nao_encontrado');
  res.json({ ok: true });
}));

router.post('/test/:alias', wrap(async (req, res) => {
  const it = store.get(normalizeAlias(req.params.alias));
  if (!it) throw new ApiError(404, 'Item não encontrado.', 'nao_encontrado');
  res.json({ ok: true, ...(await testItem(it)) });
}));

// Analisa uma URL/chave e (se pedido) já cadastra.
async function analisarESalvar({ url, apiKey, hint, alias, group, description }, salvar) {
  const r = await detect({ url, apiKey, hint, alias, group, description });
  const key = r._key;
  delete r._key;
  r.salvo = false;
  if (salvar && r.ok && r.sugestao) {
    const dup = store.findDuplicate(r.sugestao.baseUrl, key);
    if (dup) {
      r.salvo = false;
      r.duplicado = dup.alias;
      r.nota = `Já existe um item igual: "${dup.alias}".`;
      return r;
    }
    const item = sanitizeItem({ ...r.sugestao, apiKey: key, alias: uniqueAlias(r.sugestao.alias), enabled: true });
    await backup.guardar(item.alias, 'criado', null); // NOVO (melhoria 8)
    await store.upsert(item);
    r.salvo = true;
    r.item = publicItem(item);
    r.desejosParecidos = await desejos.parecidosComItem(item); // NOVO (fila de desejos)
  }
  return r;
}

router.post('/detect', wrap(async (req, res) => {
  const b = req.body || {};
  const r = await analisarESalvar({
    url: b.url, apiKey: b.apiKey, hint: b.hint, alias: b.alias, group: b.group, description: optString(b.description, 'description', 300),
  }, b.salvar !== false);
  res.json({ ...r, ok: r.ok });
}));

// Cadastro em massa: uma linha por item, "URL CHAVE" (em qualquer ordem). Linhas começando com # são ignoradas.
router.post('/bulk', wrap(async (req, res) => {
  const b = req.body || {};
  const linhas = String(b.texto || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (!linhas.length) throw new ApiError(400, 'Nenhuma linha para processar.', 'campo_invalido');
  if (linhas.length > 20) throw new ApiError(400, 'Envie no máximo 20 linhas por vez (o painel faz isso sozinho).', 'campo_invalido');
  const results = await mapLimit(linhas, 3, async (linha) => {
    const toks = linha.split(/[\s|]+/).filter(Boolean);
    const url = toks.find((t) => /^https?:\/\//i.test(t));
    const key = toks.find((t) => t !== url) || '';
    const mostra = url ? url.replace(/([?&][^=&#]*(?:key|token|secret|appid)[^=&#]*=)[^&#]*/gi, '$1***').slice(0, 120) : linha.slice(0, 40) + '…';
    if (!url) return { linha: mostra, ok: false, motivo: 'Linha sem URL (precisa começar com http:// ou https://).' };
    try {
      const r = await analisarESalvar({ url, apiKey: key, hint: b.hint, group: b.grupo }, true);
      return { linha: mostra, ok: r.ok, salvo: r.salvo, alias: r.item && r.item.alias, duplicado: r.duplicado, tipo: r.tipo, motivo: r.motivo || r.nota, desejosParecidos: r.desejosParecidos }; // NOVO (fila de desejos)
    } catch (e) { return { linha: mostra, ok: false, motivo: e.message }; }
  });
  res.json({ ok: true, resultados: results });
}));

router.get('/export', (req, res) => {
  res.setHeader('Content-Disposition', 'attachment; filename="chave-mestra-registro.json"');
  res.json({ versao: 1, exportadoEm: new Date().toISOString(), itens: store.exportable() });
});

router.post('/import', wrap(async (req, res) => {
  const b = req.body;
  const arr = Array.isArray(b) ? b : (b && Array.isArray(b.itens) ? b.itens : null);
  if (!arr) throw new ApiError(400, 'Envie o JSON exportado pelo painel (com a lista "itens").', 'campo_invalido');
  const { itens, erros } = store.fromList(arr);
  const modo = b && b.modo === 'substituir' ? 'substituir' : 'mesclar';
  // NOVO (melhoria 8): antes de importar, guarda o que vai sumir (modo
  // substituir) e a versão anterior do que vai mudar — importar errado
  // também dá pra desfazer item a item. Item igual ao atual não gera backup.
  const novosPorAlias = new Map(itens.map((i) => [i.alias, i]));
  for (const atual of store.all()) {
    if (!store.getEditable(atual.alias)) continue;
    const novo = novosPorAlias.get(atual.alias);
    if (!novo) {
      if (modo === 'substituir') await backup.guardar(atual.alias, 'apagado', atual);
    } else if (JSON.stringify({ ...atual, updatedAt: '' }) !== JSON.stringify({ ...novo, updatedAt: '' })) {
      await backup.guardar(atual.alias, 'editado', atual);
    }
  }
  if (modo === 'substituir') await store.replaceAll(itens);
  else await store.bulkUpsert(itens);
  res.json({ ok: true, modo, importados: itens.length, erros: erros.slice(0, 20), totalErros: erros.length });
}));

// HISTÓRICO (NOVO 20/12/2026, melhoria 3): últimas chamadas de IA guardadas
// no MongoDB por 7 dias — quem chamou, qual IA respondeu, quanto demorou, se
// caiu na reserva e por quê. Só a Chave Mestra entra (requireMaster no
// server.js). Uso: GET /admin/historico?limite=50 (máximo 200).
const historico = require('../lib/historico');
router.get('/historico', wrap(async (req, res) => {
  const limite = Math.min(200, Math.max(1, parseInt(req.query.limite, 10) || 50));
  res.json({ ok: true, ...(await historico.listar(limite)) });
}));

// ROBÔ TESTADOR (NOVO 20/12/2026, melhoria 5, com trava): testa os itens de
// tempos em tempos e desativa API comum que morreu (3 rodadas seguidas),
// reativando se voltar. TRAVA: download-youtube e os outros protegidos
// NUNCA são desativados — só registrados. Ver lib/robo.js.
//   POST /admin/robo/testar          -> dispara uma rodada agora (202)
//   POST /admin/robo/testar?esperar=1 -> espera terminar e devolve o resumo
//   GET  /admin/robo/status          -> última rodada, falhas, protegidos
const robo = require('../lib/robo');
router.post('/robo/testar', wrap(async (req, res) => {
  if (req.query.esperar === '1') {
    res.json(await robo.rodarRodada('manual'));
    return;
  }
  robo.rodarRodada('manual').catch((e) => console.error('[robo] rodada manual falhou:', e.message));
  res.status(202).json({ ok: true, iniciado: true, aviso: 'Rodada do robô iniciada. Veja GET /admin/robo/status.' });
}));
router.get('/robo/status', wrap(async (req, res) => {
  res.json({ ok: true, ...(await robo.status()) });
}));

// DESCRIÇÃO RICA (NOVO 20/12/2026, melhoria 6): categoria, palavras-chave e
// exemplo de caminho em cada item, pra IA escolher a API certa. O plano só
// MOSTRA o que seria preenchido (não escreve nada); aplicar só completa
// campo vazio a partir da descrição que o item já tem — descrição nenhuma
// é apagada nem reescrita, e item de ambiente (somente leitura) fica fora.
//   POST /admin/descricoes/planejar              -> plano, sem escrever
//   POST /admin/descricoes/aplicar {confirmar:1} -> preenche os vazios
const descricao = require('../lib/descricao');
router.post('/descricoes/planejar', wrap(async (req, res) => {
  const editaveis = store.all().filter((i) => store.getEditable(i.alias));
  res.json({ ok: true, aplicado: false, ...descricao.planejarPreenchimento(editaveis) });
}));
router.post('/descricoes/aplicar', wrap(async (req, res) => {
  if (!req.body || req.body.confirmar !== 1) {
    throw new ApiError(400, 'Para aplicar de verdade, envie {"confirmar":1}. Sem isso, use /admin/descricoes/planejar.', 'confirmacao_necessaria');
  }
  const editaveis = store.all().filter((i) => store.getEditable(i.alias));
  const plano = descricao.planejarPreenchimento(editaveis);
  let preenchidos = 0;
  for (const i of editaveis) {
    const novos = descricao.completarDescricao(i);
    if (!Object.keys(novos).length) continue;
    await store.upsert(sanitizeItem({ ...i, ...novos }, i));
    preenchidos++;
  }
  res.json({ ok: true, aplicado: true, preenchidos, total: plano.total, porCampo: plano.porCampo });
}));

// BACKUP COM DESFAZER (NOVO 20/12/2026, melhoria 8): versão anterior de
// cada item editado/apagado/criado no painel fica guardada por ~30 dias na
// coleção "backups" do MongoDB (chave criptografada, nunca em claro).
// Restaurar volta o item como estava — e também gera backup do estado
// atual, então o desfazer pode ser desfeito. Ver lib/backup.js.
//   GET  /admin/backups?limite=50       -> lista recente (só resumo)
//   POST /admin/backups/:id/restaurar   -> desfaz aquela mudança
router.get('/backups', wrap(async (req, res) => {
  const limite = Math.min(200, Math.max(1, parseInt(req.query.limite, 10) || 50));
  res.json({ ok: true, ...(await backup.listar(limite)) });
}));
router.post('/backups/:id/restaurar', wrap(async (req, res) => {
  res.json({ ok: true, ...(await backup.restaurar(req.params.id)) });
}));

// FILA DE DESEJOS (NOVO 20/12/2026, ordem de serviço Parte 1): pedidos que
// a Chave Mestra não soube atender, agrupados e ordenados por vezes, para
// o dono saber qual API cadastrar a seguir. Só a Chave Mestra entra
// (requireMaster no server.js). Ver lib/desejos.js.
//   GET  /admin/desejos?motivo=&origem=&status=&periodo=7 -> ranking
//   POST /admin/desejos/:id/status {status}               -> resolvido/ignorado/aberto
//   POST /admin/desejos/anotar {pedido,motivo,tentou}     -> painel anota (chat do painel)
//   POST /admin/desejos/:id/procurar                      -> Parte 2: busca "free API <tema>", até 5 resultados
//   GET  /admin/busca/uso                                 -> Parte 2: usadas este mês por chave de busca + avisos de cota
router.get('/desejos', wrap(async (req, res) => {
  res.json({ ok: true, ...(await desejos.listar({
    motivo: req.query.motivo, origem: req.query.origem,
    status: req.query.status, periodo: req.query.periodo, limite: req.query.limite,
  })) });
}));
router.post('/desejos/anotar', wrap(async (req, res) => {
  const b = req.body || {};
  if (!String(b.pedido || '').trim()) throw new ApiError(400, 'Faltou o "pedido".', 'campo_invalido');
  if (b.motivo && !desejos.MOTIVOS.includes(b.motivo)) throw new ApiError(400, 'Motivo inválido. Use: ' + desejos.MOTIVOS.join(', ') + '.', 'campo_invalido');
  // Anota em segundo plano, igual ao chat: responder não espera o banco.
  desejos.anotar({ pedido: b.pedido, motivo: b.motivo || 'sem_api', tentou: b.tentou, origem: b.origem || 'painel' });
  res.json({ ok: true, anotado: true });
}));
router.post('/desejos/:id/status', wrap(async (req, res) => {
  const status = req.body && req.body.status;
  if (!desejos.STATUS.includes(status)) throw new ApiError(400, 'Status inválido. Use: ' + desejos.STATUS.join(', ') + '.', 'campo_invalido');
  const desejo = await desejos.mudarStatus(req.params.id, status);
  if (!desejo) throw new ApiError(404, 'Desejo não encontrado.', 'nao_encontrado');
  res.json({ ok: true, desejo });
}));
router.post('/desejos/:id/procurar', wrap(async (req, res) => {
  const { desejos: lista } = await desejos.listar({ limite: 500 });
  const desejo = lista.find((d) => d.id === String(req.params.id));
  if (!desejo) throw new ApiError(404, 'Desejo não encontrado.', 'nao_encontrado');
  // NOVO (Parte 2): o botão funciona de verdade — busca "free API <tema>"
  // pelo grupo "busca" (rodízio/cota/cache do lib/busca.js) e mostra até
  // 5 resultados (título + link) pro dono escolher qual cadastrar.
  const consulta = 'free API ' + desejo.texto;
  const r = await buscaWeb.buscarWeb(store.all(), consulta, { maxResultados: 5 });
  if (!r.ok) {
    res.json({
      ok: true, disponivel: r.motivo !== 'sem_chave_busca', resultados: [], consulta,
      aviso: r.motivo === 'sem_chave_busca'
        ? 'Nenhuma chave de busca cadastrada ainda (grupo "busca", ex.: Tavily grátis). Cadastre uma e tente de novo.'
        : 'A busca não trouxe resultado agora. Tente de novo daqui a pouco ou cadastre a API na mão.',
    });
    return;
  }
  res.json({
    ok: true, disponivel: true, consulta, aliasUsado: r.aliasUsado, cache: !!r.cache,
    resultados: r.resultados.slice(0, 5).map((f) => ({ titulo: f.titulo, url: f.url, resumo: f.resumo })),
  });
}));

// BUSCA NA WEB (NOVO 20/12/2026, ordem de serviço Parte 2): quanto cada
// chave do grupo "busca" já gastou do limite grátis neste mês, com aviso
// quando alguma passa de ~90% (a busca já pula pra próxima sozinha).
router.get('/busca/uso', wrap(async (req, res) => {
  res.json({ ok: true, ...(await buscaWeb.usoBusca(store.all())) });
}));

// Chat do painel pedindo busca na web (ação {"acao":"busca"} da IA): mesma
// busca do chat do servidor, com rodízio/cota/cache. Só o dono (painel).
router.post('/busca', wrap(async (req, res) => {
  const consulta = String((req.body && (req.body.consulta || req.body.busca)) || '').trim();
  if (!consulta) throw new ApiError(400, 'Faltou a "consulta" da busca.', 'campo_invalido');
  const r = await buscaWeb.buscarWeb(store.all(), consulta, { maxResultados: 5 });
  res.json({ ok: true, ...r });
}));

// PAINEL DE PROJETOS (NOVO 25/12/2026, aprovado pelo dono): um cartão por
// projeto (Diamante Bot, Acervo, Diamante Mangá + espaço pro próximo) só
// com dado real do histórico — última chamada, chamadas/erros de hoje,
// última IA e tempo médio. Chave-filha ganha nome pela posição em
// CLIENT_KEYS (ver lib/projetos.js); nenhuma chave é trocada em projeto
// nenhum e nenhuma chave aparece na resposta. Só a Chave Mestra entra
// (requireMaster no server.js). Uso: GET /admin/projetos
const projetosPainel = require('../lib/projetos');
router.get('/projetos', wrap(async (req, res) => {
  // NOVO (28/12/2026): mesmo painel + batimento 🟢🟡🔴 em cada cartão
  // (ping real no site do projeto + erros recentes do histórico).
  res.json({ ok: true, ...(await projetosPainel.painelComBatimento()) });
}));

// PAINEL DE LOGS AO VIVO (NOVO 28/12/2026, aprovado pelo dono): erros
// e avisos com hora/minuto/segundo, últimas 24 horas, painel limpo.
// Junta duas fontes reais: o caderno da Casa (lib/logs.js — console e
// portas que responderam erro, desde que ligou) e os erros de chamada
// do histórico no MongoDB (sobrevive a reinício). Só a Chave Mestra
// entra (requireMaster no server.js).
// Uso: GET /admin/logs?horas=24&limite=300
const logsCasa = require('../lib/logs');
router.get('/logs', wrap(async (req, res) => {
  const horas = Math.min(24, Math.max(1, Number(req.query.horas) || 24));
  const limite = Math.min(500, Math.max(1, parseInt(req.query.limite, 10) || 300));
  const doHistorico = await historico.errosRecentes(horas, limite);
  const vistos = new Set();
  const juntas = [...logsCasa.listar(horas, limite), ...(doHistorico.logs || [])]
    .sort((a, b) => new Date(b.em) - new Date(a.em))
    .filter((l) => {
      const chave = l.em + '|' + l.nivel + '|' + l.mensagem;
      if (vistos.has(chave)) return false;
      vistos.add(chave);
      return true;
    })
    .slice(0, limite);
  res.json({
    ok: true,
    versao: 'painel-logs-2026-12-28',
    horas,
    retencaoHoras: 24,
    desdeQueLigou: logsCasa.desde,
    fonteHistorico: doHistorico.fonte,
    aviso: doHistorico.aviso || null,
    total: juntas.length,
    erros: juntas.filter((l) => l.nivel === 'erro').length,
    avisos: juntas.filter((l) => l.nivel === 'aviso').length,
    logs: juntas,
  });
}));

module.exports = router;

// ALIVIO DE MEMORIA (NOVO 29/12/2026, aprovado pelo dono): a vigia
// de memoria aparece no painel de logs — uso atual contra os 512 MB,
// pico desde que ligou, pesado rodando/na fila e tetos de bytes do
// cache e da midia guardada. So a Chave Mestra entra (requireMaster
// no server.js). Uso: GET /admin/memoria
router.get('/memoria', wrap(async (req, res) => {
  const baixar = require('../lib/baixar');
  res.json({
    ok: true,
    versao: 'alivio-memoria-2026-12-29',
    memoria: baixar.resumoMemoriaCasa ? baixar.resumoMemoriaCasa() : require('../lib/memoria').resumoMemoria(),
    cache: require('../lib/cache').resumoCache(),
    midiasGuardadas: require('../lib/midias').resumoMidias
      ? require('../lib/midias').resumoMidias() : null,
  });
}));
