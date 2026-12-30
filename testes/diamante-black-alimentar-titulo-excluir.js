'use strict';
// NOVO (30/12/2026, pedido do dono): titulo automatico pelo arquivo/
// conteudo quando vazio ou repetido de outro livro, aviso de
// duplicado sem guardar de novo, excluir documento so com
// confirmacao do pai. Caso real: Odisseia salva como Orgulho.
const assert = require('assert');
const { MemoriaDiamanteBlack, colecaoLocal } = require('../lib/diamante-black-memoria');
const { criarHandlers } = require('../routes/diamante-black');
const { decidirTitulo } = require('../lib/diamante-black-alimentar');
function fakeRes() { return { statusCode: null, corpo: null, status(c) { this.statusCode = c; return this; }, json(b) { this.corpo = b; return this; } }; }
async function main() {
  // 1 titulo vazio nasce do arquivo
  let d = decidirTitulo({ titulo: '', nomeArquivo: 'odisseia-homero (1).txt', texto: 'Canta, o Musa...', titulosExistentes: [] });
  assert.strictEqual(d.titulo, 'Odisseia Homero'); assert.strictEqual(d.automatico, true);
  console.log('OK 1 titulo vazio nasce do nome do arquivo:', d.titulo);
  // 2 titulo repetido de outro livro (a zebra real)
  d = decidirTitulo({ titulo: 'Orgulho e Preconceito - Jane Austen', nomeArquivo: 'odisseia-homero (1).txt', texto: 'Canta, o Musa...', titulosExistentes: ['Orgulho e Preconceito - Jane Austen'] });
  assert.strictEqual(d.titulo, 'Odisseia Homero'); assert.strictEqual(d.automatico, true);
  console.log('OK 2 titulo repetido de outro arquivo vira Odisseia Homero');
  // 3 mesmo livro reenviado inteiro: titulo fica
  d = decidirTitulo({ titulo: 'Drácula - Bram Stoker', nomeArquivo: 'dracula-bram-stoker.pdf', texto: 'x', titulosExistentes: ['Drácula - Bram Stoker'] });
  assert.strictEqual(d.titulo, 'Drácula - Bram Stoker'); assert.strictEqual(d.automatico, false);
  console.log('OK 3 mesmo livro mantem o titulo do pai');
  // 4 textao sem titulo nasce da primeira linha
  d = decidirTitulo({ titulo: '', nomeArquivo: '', texto: 'Regras da casa nova\n\nConteudo aqui.', titulosExistentes: [] });
  assert.strictEqual(d.titulo, 'Regras da casa nova');
  console.log('OK 4 textao sem titulo nasce da primeira linha');

  const memoria = new MemoriaDiamanteBlack({ memorias: colecaoLocal(), regras: colecaoLocal(), conversas: colecaoLocal(), documentos: colecaoLocal(), pedacos: colecaoLocal() });
  const handlers = criarHandlers({ memoria, personalidadeAtual: '(pers)',
    verificarChave: async (req) => req.headers['x-chave'] === 'pai' ? { ok: true, nivel: 'so_pai', quem: 'pai' } : { ok: true, nivel: 'publico', quem: 'grupo' },
    chamarCerebro: async () => 'ok' });
  const pai = (b) => ({ headers: { 'x-chave': 'pai' }, body: b });
  const pub = (b) => ({ headers: { 'x-chave': 'x' }, body: b });
  const livro = (nome) => Buffer.from((nome + ' capitulo um com texto bastante pra guardar. ').repeat(30)).toString('base64');

  let res = fakeRes();
  await handlers.alimentar(pai({ titulo: 'Orgulho e Preconceito - Jane Austen', nome: 'orgulho-e-preconceito-jane-austen.txt', tipo: 'text/plain', base64: livro('Orgulho'), etiquetas: ['livro', 'orgulho'] }), res);
  assert.strictEqual(res.statusCode, 201, JSON.stringify(res.corpo));
  console.log('OK 5 primeiro livro guardado com titulo do pai');

  // A zebra: Odisseia com titulo do Orgulho ainda no campo
  res = fakeRes();
  await handlers.alimentar(pai({ titulo: 'Orgulho e Preconceito - Jane Austen', nome: 'odisseia-homero (1).txt', tipo: 'text/plain', base64: livro('Odisseia'), etiquetas: ['livro'] }), res);
  assert.strictEqual(res.statusCode, 201, JSON.stringify(res.corpo));
  assert.strictEqual(res.corpo.documento.titulo, 'Odisseia Homero');
  assert.strictEqual(res.corpo.titulo_automatico, true);
  assert.ok(res.corpo.aviso.includes('Titulo automatico'));
  const idOdisseia = res.corpo.documento.id;
  console.log('OK 6 Odisseia identificada pelo arquivo, aviso no recado');

  // Duplicado exato: aviso, nao guarda de novo
  res = fakeRes();
  await handlers.alimentar(pai({ titulo: 'Odisseia Homero', nome: 'odisseia-homero (1).txt', tipo: 'text/plain', base64: livro('Odisseia'), etiquetas: ['livro'] }), res);
  assert.strictEqual(res.statusCode, 200); assert.strictEqual(res.corpo.duplicado, true);
  assert.ok(res.corpo.recado.includes('Duplicado'));
  res = fakeRes(); await handlers.listarDocumentos(pai({}), res);
  assert.strictEqual(res.corpo.total, 2);
  console.log('OK 7 duplicado avisado e nao guardado de novo (total continua 2)');

  // Excluir sem confirmacao: nao exclui
  res = fakeRes(); await handlers.excluirDocumento(pai({ id: idOdisseia }), res);
  assert.strictEqual(res.statusCode, 400);
  // Excluir como publico: proibido
  res = fakeRes(); await handlers.excluirDocumento(pub({ id: idOdisseia, confirmar: true }), res);
  assert.strictEqual(res.statusCode, 403);
  console.log('OK 8 sem confirmacao 400, publico 403, nada excluido');

  // Excluir com confirmacao do pai: documento + pedacos somem
  res = fakeRes(); await handlers.excluirDocumento(pai({ id: idOdisseia, confirmar: true }), res);
  assert.strictEqual(res.statusCode, 200, JSON.stringify(res.corpo));
  assert.ok(res.corpo.pedacos_excluidos >= 1);
  res = fakeRes(); await handlers.listarDocumentos(pai({}), res);
  assert.strictEqual(res.corpo.total, 1);
  assert.strictEqual(res.corpo.documentos[0].titulo, 'Orgulho e Preconceito - Jane Austen');
  const pedacosRestantes = memoria.pedacos.itens.filter((p) => p.documento_id === idOdisseia);
  assert.strictEqual(pedacosRestantes.length, 0);
  console.log('OK 9 excluir com confirmacao apaga documento e pedacos');

  // Excluir de novo: 404 honesto
  res = fakeRes(); await handlers.excluirDocumento(pai({ id: idOdisseia, confirmar: true }), res);
  assert.strictEqual(res.statusCode, 404);
  console.log('OK 10 excluir inexistente 404 honesto');
  console.log('TODOS PASSARAM 10/10');
}
main().catch((e) => { console.error('FALHOU', e); process.exit(1); });
