'use strict';
// Teste poderes Diamante Black (30/12/2026): pesquisa + visao, sem rede.
const assert = require('assert');
const { querPesquisaWeb, pesquisarNaInternet, normalizarFoto } = require('../lib/diamante-black-poderes');
const { MemoriaDiamanteBlack, colecaoLocal } = require('../lib/diamante-black-memoria');
const { criarHandlers } = require('../routes/diamante-black');
(async () => {
  let n = 0; const ok = (nome) => { n += 1; console.log('ok', n, '-', nome); };
  assert.strictEqual(querPesquisaWeb('pesquisa na internet quem ganhou ontem'), true);
  assert.strictEqual(querPesquisaWeb('quem é Ulisses na Odisseia?'), false);
  assert.strictEqual(querPesquisaWeb('me manda uma foto de gato'), false); ok('trava pesquisa: pede sim, papo e midia nao');
  const foto = normalizarFoto({ imagem: 'data:image/jpeg;base64,' + Buffer.from('foto-teste').toString('base64') });
  assert.strictEqual(foto.length, 1); assert.strictEqual(foto[0].tipo, 'imagem');
  assert.strictEqual(normalizarFoto({ imagem: 'https://exemplo/foto.jpg' }).length, 0); ok('foto dataUri entra, URL de fora nao');
  const memoria = new MemoriaDiamanteBlack({ memorias: colecaoLocal(), regras: colecaoLocal(), conversas: colecaoLocal(), documentos: colecaoLocal(), pedacos: colecaoLocal() });
  let viuMidias = null; let promptViu = '';
  const handlers = criarHandlers({
    memoria,
    verificarChave: async () => ({ ok: true, nivel: 'so_pai', quem: 'pai' }),
    chamarCerebro: async ({ prompt, midias }) => { promptViu = prompt; viuMidias = midias; return { texto: 'resposta poderes', provider: 'teste' }; },
    buscarInternet: async (consulta) => ({ ok: true, aliasUsado: 'tavily', resposta: 'Resumo real.',
      resultados: [{ titulo: 'Fonte Real', url: 'https://exemplo.test/materia', resumo: 'Trecho real da materia.' }] }),
  });
  const chamar = async (body) => { let corpo; const res = { status(c) { this.c = c; return this; }, json(b) { corpo = b; return this; } };
    await handlers.conversar({ headers: {}, body }, res); return corpo; };
  const r1 = await chamar({ mensagem: 'pesquisa na internet a noticia de hoje' });
  assert.strictEqual(r1.pesquisa.estado, 'ok'); assert.strictEqual(r1.pesquisa.fontes.length, 1);
  assert.ok(promptViu.includes('https://exemplo.test/materia')); ok('pesquisa fonte real no prompt e na resposta');
  const r2 = await chamar({ mensagem: 'o que tem nessa foto?', imagem: 'data:image/png;base64,' + Buffer.from('png-teste').toString('base64') });
  assert.strictEqual(r2.foto_recebida, true); assert.strictEqual(viuMidias.length, 1);
  assert.ok(promptViu.includes('FOTO ANEXADA')); ok('foto chega no cerebro multimodal');
  const r3 = await chamar({ mensagem: 'oi filho' });
  assert.strictEqual(r3.pesquisa.estado, 'nao-pedida'); assert.strictEqual(r3.foto_recebida, false); ok('papo normal nao gasta busca');
  const sem = await pesquisarNaInternet('pesquisa na internet x', { buscar: async () => ({ ok: false, motivo: 'sem_resultado', resultados: [] }) });
  assert.strictEqual(sem.estado, 'sem-resultado'); ok('sem resultado honesto');
  console.log('PODERES', n + '/' + n);
})().catch((e) => { console.error(e); process.exit(1); });
