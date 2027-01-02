'use strict';
// Teste preparo em paralelo (02/01/2027), sem rede real.
// Prova: buscas juntas (tempo perto da mais lenta, nao da soma),
// resultado/prompt iguais aos da fila, falha de uma busca nao
// derruba a resposta, nivel respeitado em todas as buscas.
const assert = require('assert');
const { prepararBuscas } = require('../lib/diamante-black-preparo');
const { criarHandlers } = require('../routes/diamante-black');

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

function memoriaMock({ atraso = 120, falhar = null, niveis = [] } = {}) {
  const etapa = (nome, valor) => async (mensagem, { nivel } = {}) => {
    niveis.push([nome, nivel]);
    await espera(atraso);
    if (falhar === nome) throw new Error('falha simulada ' + nome);
    return valor;
  };
  return {
    buscarRegras: etapa('regras', [{ _id: 'r1', texto: 'regra da casa' }]),
    buscar: etapa('memorias', [{ _id: 'm1', titulo: 'Louro', texto: 'Louro e o papagaio verde.' }]),
    buscarPedacos: etapa('pedacos', [{ _id: 'p1', titulo: 'Livro', texto: 'pedaco do livro' }]),
    buscarConversas: etapa('conversas', [{ pergunta: 'oi', resposta: 'e ai pai' }]),
    guardarConversa: async () => {},
  };
}
const buscarOnixMock = (niveis, atraso = 120) => async (mensagem, { nivel } = {}) => {
  niveis.push(['conjunta', nivel]);
  await espera(atraso);
  return { estado: 'ok', pedacos: [{ _id: 'o1', titulo: 'Crime e Castigo', texto: 'pedaco do onix', casa_origem: 'onix' }], regras: [{ _id: 'r2', texto: 'regra do onix' }] };
};

(async () => {
  let n = 0; const ok = (nome) => { n += 1; console.log('ok', n, '-', nome); };

  // 1) Paralelo: 5 buscas de 120ms juntas custam perto de 120ms,
  // nao os 600ms da soma. Fila (PREPARO_PARALELO=nao) custa a soma.
  const niveis = [];
  let inicio = Date.now();
  const par = await prepararBuscas({ memoria: memoriaMock({ niveis }), buscarOnix: buscarOnixMock(niveis), mensagem: 'quem e o louro?', nivel: 'publico', env: {} });
  const tempoPar = Date.now() - inicio;
  assert.ok(tempoPar < 320, 'paralelo demorou ' + tempoPar + 'ms (soma seria ~600ms)');
  ok('paralelo perto da mais lenta (' + tempoPar + 'ms, soma seria ~600ms)');

  inicio = Date.now();
  const seq = await prepararBuscas({ memoria: memoriaMock({}), buscarOnix: buscarOnixMock([]), mensagem: 'quem e o louro?', nivel: 'publico', env: { PREPARO_PARALELO: 'nao' } });
  const tempoSeq = Date.now() - inicio;
  assert.ok(tempoSeq >= 550, 'fila demorou so ' + tempoSeq + 'ms');
  ok('volta atras PREPARO_PARALELO=nao volta pra fila (' + tempoSeq + 'ms)');

  // 2) Resultado igual nos dois jeitos, ordem preservada
  // (regras da Casa primeiro, regras do Onix depois).
  const semTempos = (r) => JSON.stringify({ regras: r.regras, memorias: r.memorias, pedacosCasa: r.pedacosCasa, pedacosOnix: r.pedacosOnix, buscaConjunta: r.buscaConjunta, conversas: r.conversas });
  assert.strictEqual(semTempos(par), semTempos(seq));
  assert.deepStrictEqual(par.regras.map((r) => r._id), ['r1', 'r2']);
  assert.strictEqual(par.buscaConjunta.estado, 'ok');
  ok('resultado e ordem iguais ao sequencial');

  // 3) Tempos por etapa registrados; nivel respeitado em todas.
  for (const etapa of ['regras_ms', 'memorias_ms', 'pedacos_ms', 'conjunta_ms', 'conversas_ms']) {
    assert.ok(typeof par.tempos[etapa] === 'number' && par.tempos[etapa] >= 100, etapa + ' sem tempo');
  }
  assert.deepStrictEqual(niveis.map(([e]) => e).sort(), ['conjunta', 'conversas', 'memorias', 'pedacos', 'regras']);
  assert.ok(niveis.every(([, nivel]) => nivel === 'publico'));
  ok('tempos por etapa + nivel publico em todas as buscas');

  // 4) Falha de uma busca nao derruba as outras nem a resposta.
  const comFalha = await prepararBuscas({ memoria: memoriaMock({ falhar: 'pedacos', atraso: 10 }), buscarOnix: buscarOnixMock([], 10), mensagem: 'oi', nivel: 'so_pai', env: {} });
  assert.deepStrictEqual(comFalha.pedacosCasa, []);
  assert.strictEqual(comFalha.memorias.length, 1);
  assert.deepStrictEqual(comFalha.falhas.map((f) => f.etapa), ['pedacos']);
  ok('falha de uma busca volta vazia e registrada, resto de pe');

  // 5) Prompt identico paralelo x fila, pela rota de verdade.
  const prompts = [];
  for (const envValor of [undefined, 'nao']) {
    if (envValor === undefined) delete process.env.PREPARO_PARALELO; else process.env.PREPARO_PARALELO = envValor;
    const handlers = criarHandlers({
      memoria: memoriaMock({ atraso: 30 }),
      verificarChave: async () => ({ ok: true, nivel: 'so_pai', quem: 'pai' }),
      chamarCerebro: async ({ prompt }) => { prompts.push(prompt); return { texto: 'resposta teste', provider: 'teste' }; },
      buscarOnix: buscarOnixMock([], 30),
    });
    let corpo; const res = { status(c) { this.c = c; return this; }, json(b) { corpo = b; return this; } };
    await handlers.conversar({ headers: {}, body: { mensagem: 'quem e o louro?' } }, res);
    assert.strictEqual(corpo.ok, true);
    assert.deepStrictEqual(corpo.preparo_falhas, []);
  }
  delete process.env.PREPARO_PARALELO;
  assert.strictEqual(prompts[0], prompts[1]);
  ok('prompt byte a byte igual paralelo x fila');

  // 6) Rota responde mesmo com busca falhando (antes era erro 500).
  const handlersFalha = criarHandlers({
    memoria: memoriaMock({ falhar: 'memorias', atraso: 10 }),
    verificarChave: async () => ({ ok: true, nivel: 'publico', quem: 'comum' }),
    chamarCerebro: async () => ({ texto: 'respondi mesmo assim', provider: 'teste' }),
    buscarOnix: buscarOnixMock([], 10),
  });
  let corpoF; const resF = { status(c) { this.c = c; return this; }, json(b) { corpoF = b; return this; } };
  await handlersFalha.conversar({ headers: {}, body: { mensagem: 'oi tudo bem?' } }, resF);
  assert.strictEqual(corpoF.ok, true);
  assert.strictEqual(corpoF.resposta, 'respondi mesmo assim');
  assert.deepStrictEqual(corpoF.preparo_falhas.map((f) => f.etapa), ['memorias']);
  ok('rota responde com busca falhando, falha dita na resposta');

  console.log('OK diamante-black-preparo-paralelo:', n + '/' + n);
})().catch((e) => { console.error(e); process.exit(1); });
