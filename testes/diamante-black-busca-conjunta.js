'use strict';
// Teste busca conjunta Casa + Onix (30/12/2026), sem rede real.
const assert = require('assert');
const { buscarNoOnix, configuracao, normalizarUrl } = require('../lib/diamante-black-busca-onix');
const { MemoriaDiamanteBlack, colecaoLocal } = require('../lib/diamante-black-memoria');
const { criarHandlers } = require('../routes/diamante-black');

(async () => {
  let n = 0; const ok = (nome) => { n += 1; console.log('ok', n, '-', nome); };
  assert.strictEqual(normalizarUrl('diamante-black-onix.onrender.com/'), 'https://diamante-black-onix.onrender.com'); ok('url sem esquema arrumada');
  assert.strictEqual(configuracao({ BUSCA_ONIX_LIGADA: 'sim' }).ligada, true); ok('liga com sim');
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
  // Conversar junta os dois armarios e marca origem.
  const memoria = new MemoriaDiamanteBlack({ memorias: colecaoLocal(), regras: colecaoLocal(), conversas: colecaoLocal(), documentos: colecaoLocal(), pedacos: colecaoLocal() });
  await memoria.alimentar({ titulo: 'Casa', texto: 'O Louro mora com o oficial em Muritiba.', nivel: 'so_pai' });
  const handlers = criarHandlers({
    memoria, verificarChave: async () => ({ ok: true, nivel: 'so_pai', quem: 'pai' }),
    chamarCerebro: async () => ({ texto: 'resposta', provider: 'teste' }),
    buscarOnix: async () => r,
  });
  let corpo; const res = { status(c) { this.c = c; return this; }, json(b) { corpo = b; return this; } };
  await handlers.conversar({ body: { mensagem: 'Quem e o Louro?' } }, res);
  assert.strictEqual(corpo.busca_conjunta.estado, 'ok');
  assert.ok(corpo.pedacos_usados.some((p) => p.casa_origem === 'onix'));
  assert.ok(corpo.pedacos_usados.some((p) => p.casa_origem === 'turquesa')); ok('conversa junta dois armarios com origem');
  console.log('busca conjunta', n + '/' + n);
})().catch((e) => { console.error(e); process.exit(1); });
