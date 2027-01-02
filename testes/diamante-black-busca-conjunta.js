'use strict';
// Teste busca conjunta Casa + Onix (30/12/2026), sem rede real.
const assert = require('assert');
const { buscarNoOnix, configuracao, normalizarUrl, resolverTetoMs, TETO_BUSCA_ONIX_PADRAO_MS } = require('../lib/diamante-black-busca-onix');
const { MemoriaDiamanteBlack, colecaoLocal } = require('../lib/diamante-black-memoria');
const { criarHandlers } = require('../routes/diamante-black');

(async () => {
  let n = 0; const ok = (nome) => { n += 1; console.log('ok', n, '-', nome); };
  assert.strictEqual(normalizarUrl('diamante-black-onix.onrender.com/'), 'https://diamante-black-onix.onrender.com'); ok('url sem esquema arrumada');
  assert.strictEqual(configuracao({ BUSCA_ONIX_LIGADA: 'sim' }).ligada, true); ok('liga com sim');
  // Teto 5s (02/01/2027, pode do pai): padrao, variavel, invalida.
  assert.strictEqual(TETO_BUSCA_ONIX_PADRAO_MS, 5000);
  assert.strictEqual(resolverTetoMs({}), 5000); ok('teto padrao 5000 sem variavel');
  assert.strictEqual(resolverTetoMs({ BUSCA_ONIX_TETO_MS: '20000' }), 20000); ok('variavel volta ao teto antigo 20000');
  assert.strictEqual(resolverTetoMs({ BUSCA_ONIX_TETO_MS: 'abc' }), 5000);
  assert.strictEqual(resolverTetoMs({ BUSCA_ONIX_TETO_MS: '10' }), 5000);
  assert.strictEqual(resolverTetoMs({ BUSCA_ONIX_TETO_MS: '999999' }), 5000); ok('variavel invalida/fora da faixa volta ao padrao');
  assert.strictEqual(resolverTetoMs({ BUSCA_ONIX_TETO_MS: '20000' }, 3000), 3000); ok('timeout explicito vence a variavel');
  assert.strictEqual((await buscarNoOnix('louro', { env: {} })).estado, 'desligada'); ok('desligada nao chama');
  assert.strictEqual((await buscarNoOnix('louro', { env: { BUSCA_ONIX_LIGADA: 'sim' } })).estado, 'sem-configuracao'); ok('sem variavel falha honesto');
  const env = { BUSCA_ONIX_LIGADA: 'sim', ONIX_CASA_URL: 'https://onix.exemplo', LIGACAO_TURQUESA_KEY: 'chave-teste' };
  const fetchOk = async (url, op) => {
    assert.strictEqual(url, 'https://onix.exemplo/buscar');
    assert.strictEqual(op.headers['x-onix-key'], 'chave-teste');
    return { ok: true, status: 200, json: async () => ({ achados: [{ titulo: 'Teste do Louro', trecho: 'O Louro e o papagaio do oficial.', nivel: 'so_pai', casa_origem: 'onix', ordem: 0 }], regras: [] }) };
  };
  const r = await buscarNoOnix('Quem e o Louro?', { env, fetchFn: fetchOk });
  assert.strictEqual(r.estado, 'ok'); assert.strictEqual(r.pedacos[0].casa_origem, 'onix'); ok('acha no Onix com origem');
  const rFalha = await buscarNoOnix('x', { env, fetchFn: async () => { throw new Error('caiu'); } });
  assert.strictEqual(rFalha.estado, 'falhou'); ok('falha honesta sem lancar');
  // Timeout: Onix demora alem do teto -> volta vazio honesto,
  // estado falhou + motivo timeout, sem fingir conteudo.
  const fetchLento = (url, op) => new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve({ ok: true, status: 200, json: async () => ({ achados: [{ titulo: 'Tarde', trecho: 'chegou tarde', nivel: 'so_pai' }], regras: [] }) }), 5000);
    if (op && op.signal) op.signal.addEventListener('abort', () => { clearTimeout(t); const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
  });
  const inicioTimeout = Date.now();
  const rTimeout = await buscarNoOnix('x', { env, fetchFn: fetchLento, timeoutMs: 40 });
  assert.strictEqual(rTimeout.estado, 'falhou');
  assert.strictEqual(rTimeout.motivo, 'timeout');
  assert.strictEqual(rTimeout.pedacos.length, 0);
  assert.ok(Date.now() - inicioTimeout < 2000, 'timeout cortou no teto, nao esperou o Onix'); ok('timeout volta vazio honesto no teto');
  // Conversar junta os dois armarios e marca origem.
  const memoria = new MemoriaDiamanteBlack({ memorias: colecaoLocal(), regras: colecaoLocal(), conversas: colecaoLocal(), documentos: colecaoLocal(), pedacos: colecaoLocal() });
  await memoria.alimentar({ titulo: 'Casa', texto: 'O Louro mora com o oficial em Muritiba.', nivel: 'so_pai' });
  const handlers = criarHandlers({
    memoria, verificarChave: async () => ({ ok: true, nivel: 'so_pai', quem: 'pai' }),
    chamarCerebro: async () => ({ texto: 'resposta', provider: 'teste' }),
    buscarOnix: async () => r,
  });
  let corpo; const res = { status(c) { this.c = c; return this; }, json(b) { corpo = b; return this; } };
  const logs = []; const logOriginal = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try { await handlers.conversar({ body: { mensagem: 'Quem e o Louro?' } }, res); } finally { console.log = logOriginal; }
  assert.strictEqual(corpo.busca_conjunta.estado, 'ok');
  assert.ok(corpo.pedacos_usados.some((p) => p.casa_origem === 'onix'));
  assert.ok(corpo.pedacos_usados.some((p) => p.casa_origem === 'turquesa')); ok('conversa junta dois armarios com origem');
  // Log [tempo] com estado/contagens da conjunta (02/01/2027).
  const linhaTempo = logs.find((l) => l.includes('[diamante-black][tempo]'));
  assert.ok(linhaTempo, 'log [tempo] saiu');
  const tempo = JSON.parse(linhaTempo.slice(linhaTempo.indexOf('{')));
  assert.strictEqual(tempo.conjunta_estado, 'ok');
  assert.strictEqual(tempo.conjunta_pedacos, 1);
  assert.strictEqual(tempo.conjunta_regras, 0); ok('log [tempo] com conjunta_estado e contagens');
  // Conjunta em timeout: log diz timeout, resposta segue honesta.
  const handlersTimeout = criarHandlers({
    memoria, verificarChave: async () => ({ ok: true, nivel: 'publico', quem: 'comum' }),
    chamarCerebro: async () => ({ texto: 'resposta', provider: 'teste' }),
    buscarOnix: async () => ({ estado: 'falhou', motivo: 'timeout', pedacos: [], regras: [], teto_ms: 5000, erro: 'casa do Onix nao respondeu no tempo.' }),
  });
  let corpo2; const res2 = { status(c) { this.c = c; return this; }, json(b) { corpo2 = b; return this; } };
  const logs2 = [];
  console.log = (...args) => logs2.push(args.join(' '));
  try { await handlersTimeout.conversar({ body: { mensagem: 'oi' } }, res2); } finally { console.log = logOriginal; }
  assert.strictEqual(corpo2.busca_conjunta.estado, 'falhou');
  assert.strictEqual(corpo2.busca_conjunta.motivo, 'timeout');
  const linha2 = logs2.find((l) => l.includes('[diamante-black][tempo]'));
  const tempo2 = JSON.parse(linha2.slice(linha2.indexOf('{')));
  assert.strictEqual(tempo2.conjunta_estado, 'timeout');
  assert.strictEqual(tempo2.conjunta_pedacos, 0); ok('log [tempo] marca timeout da conjunta');
  console.log('busca conjunta', n + '/' + n);
})().catch((e) => { console.error(e); process.exit(1); });
