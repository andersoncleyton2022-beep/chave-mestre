'use strict';
// Teste porta cliente Diamante Black (30/12/2026), sem rede real.
const assert = require('assert');
process.env.DIAMANTE_BLACK_KEY = 'chave-teste-cliente';
const { verificarChaveCliente } = require('../lib/diamante-black-casa');
const { listarDocumentosNoOnix, buscarNoOnix } = require('../lib/diamante-black-busca-onix');
const { MemoriaDiamanteBlack, colecaoLocal } = require('../lib/diamante-black-memoria');
const { criarHandlers } = require('../routes/diamante-black');

(async () => {
  let n = 0; const ok = (nome) => { n += 1; console.log('ok', n, '-', nome); };
  assert.strictEqual((await verificarChaveCliente({ headers: {}, body: {} })).ok, false); ok('sem chave recusa');
  const pai = await verificarChaveCliente({ headers: { 'x-diamante-black-key': 'chave-teste-cliente' }, body: { nivel: 'so_pai' } });
  assert.strictEqual(pai.ok, true); assert.strictEqual(pai.nivel, 'so_pai'); assert.strictEqual(pai.quem, 'diamante-black'); ok('chave-filha + nivel so_pai');
  const fam = await verificarChaveCliente({ headers: { authorization: 'Bearer chave-teste-cliente' }, body: {} });
  assert.strictEqual(fam.nivel, 'familia'); ok('sem nivel nasce familia');
  // Nivel vai no corpo e no cabecalho pra casa do Onix.
  const env = { BUSCA_ONIX_LIGADA: 'sim', ONIX_CASA_URL: 'https://onix.exemplo', LIGACAO_TURQUESA_KEY: 'ligacao-teste' };
  let viuNivel = null;
  await buscarNoOnix('louro', { nivel: 'so_pai', env, fetchFn: async (url, op) => { viuNivel = op.headers['x-diamante-nivel']; return { ok: true, status: 200, json: async () => ({ achados: [], regras: [] }) }; } });
  assert.strictEqual(viuNivel, 'so_pai'); ok('nivel no cabecalho da ligacao');
  const docs = await listarDocumentosNoOnix({ nivel: 'so_pai', env, fetchFn: async (url, op) => {
    assert.ok(url.includes('/documentos?nivel=so_pai')); assert.strictEqual(op.headers['x-diamante-nivel'], 'so_pai');
    return { ok: true, status: 200, json: async () => ({ documentos: [{ titulo: 'Crime e Castigo', formato: 'pdf', nivel: 'so_pai', quantidade_pedacos: 900 }] }) };
  } });
  assert.strictEqual(docs.documentos[0].casa_origem, 'onix'); ok('inventario Onix com nivel');
  // Conversar: contexto do Onix + contagem de livros dos dois lados.
  const memoria = new MemoriaDiamanteBlack({ memorias: colecaoLocal(), regras: colecaoLocal(), conversas: colecaoLocal(), documentos: colecaoLocal(), pedacos: colecaoLocal() });
  await memoria.alimentar({ titulo: 'Dracula', texto: 'Jonathan Harker viaja para a Transilvania.', formato: 'pdf', etiquetas: ['livro'], nivel: 'so_pai' });
  await memoria.alimentar({ titulo: 'Orgulho e Preconceito', texto: 'Elizabeth Bennet e o senhor Darcy.', formato: 'pdf', etiquetas: ['livro'], nivel: 'so_pai' });
  let promptViu = '';
  const handlers = criarHandlers({
    memoria, verificarChave: verificarChaveCliente,
    chamarCerebro: async ({ prompt }) => { promptViu = prompt; return { texto: 'resposta teste', provider: 'teste' }; },
    listarDocumentosOnix: async () => docs,
  });
  const chamar = async (body) => { let corpo; const res = { status(c) { this.c = c; return this; }, json(b) { corpo = b; return this; } };
    await handlers.conversar({ headers: { 'x-diamante-black-key': 'chave-teste-cliente' }, body }, res); return corpo; };
  const r1 = await chamar({ mensagem: 'Quem e Raskolnikov?', nivel: 'so_pai',
    contexto_onix: [{ titulo: 'Crime e Castigo', trecho: 'Raskolnikov e o estudante de Sao Petersburgo.', ordem: 581, nivel: 'so_pai' }] });
  assert.ok(r1.pedacos_usados.some((p) => p.casa_origem === 'onix')); assert.ok(promptViu.includes('Raskolnikov')); ok('contexto Onix entra com origem');
  const r2 = await chamar({ mensagem: 'Quantos livros voce tem?', nivel: 'so_pai' });
  assert.strictEqual(r2.inventario.livros_total, 3); assert.strictEqual(r2.inventario.casa_turquesa, 2); assert.strictEqual(r2.inventario.casa_onix, 1);
  assert.ok(r2.resposta.includes('Crime e Castigo')); ok('contagem 3 livros dois armarios'); // NOVO: contagem direta, sem cerebro
  // NOVO (30/12/2026): regras em PDF nao e livro, cerebro teimoso
  // nem e chamado na contagem, pergunta do jeito do pai entende.
  await memoria.alimentar({ titulo: 'Regras do oficial e detalhe dos projetos', texto: 'Nunca apagar codigo.', formato: 'pdf', etiquetas: ['regras'], nivel: 'so_pai' });
  let cerebroChamado = 0;
  const handlers2 = criarHandlers({
    memoria, verificarChave: verificarChaveCliente,
    chamarCerebro: async () => { cerebroChamado += 1; return { texto: 'Tres livros: Orgulho, Dracula e Regras', provider: 'teimoso' }; },
    listarDocumentosOnix: async ({ nivel }) => { assert.strictEqual(nivel, 'so_pai'); return docs; },
  });
  const chamar2 = async (body) => { let corpo; const res = { status(c) { this.c = c; return this; }, json(b) { corpo = b; return this; } };
    await handlers2.conversar({ headers: { 'x-diamante-black-key': 'chave-teste-cliente' }, body }, res); return corpo; };
  const r3 = await chamar2({ mensagem: 'Quanto livro o pai deu pra vc estudar filho', nivel: 'so_pai' });
  assert.strictEqual(cerebroChamado, 0); assert.strictEqual(r3.inventario.livros_total, 3);
  assert.ok(r3.resposta.includes('Crime e Castigo')); assert.ok(!r3.resposta.includes('Regras'));
  assert.strictEqual(r3.inventario.livros_onix, 1); ok('contagem direta sem regras, cerebro fora');
  // Onix falhando: conta o que enxerga e avisa honesto.
  const handlers3 = criarHandlers({
    memoria, verificarChave: verificarChaveCliente,
    chamarCerebro: async () => { throw new Error('nao devia chamar'); },
    listarDocumentosOnix: async () => ({ estado: 'falhou', documentos: [], erro: 'dormindo' }),
  });
  let corpo3; const res3 = { status(c) { this.c = c; return this; }, json(b) { corpo3 = b; return this; } };
  await handlers3.conversar({ headers: { 'x-diamante-black-key': 'chave-teste-cliente' }, body: { mensagem: 'quais livros voce tem?', nivel: 'so_pai' } }, res3);
  assert.strictEqual(corpo3.inventario.livros_total, 2); assert.ok(corpo3.resposta.includes('Aviso honesto')); ok('falha do outro armario avisada');
  console.log('cliente diamante black', n + '/' + n);
})().catch((e) => { console.error(e); process.exit(1); });
