'use strict';
// NOVO (30/12/2026): marcador de espaco do MongoDB — so numeros.
const assert = require('assert');
const { montarMarcador, formatarMB } = require('../lib/diamante-black-marcador');
const MB = 1024 * 1024;
let n = 0;
function ok(nome, fn) { fn(); n++; console.log('ok -', nome); }

ok('usado = dados + indices, livre e percentual certos', () => {
  const m = montarMarcador({ dataSize: 10 * MB, indexSize: 2 * MB }, { documentos: 7, pedacos: 1900 });
  assert.strictEqual(m.usado_bytes, 12 * MB);
  assert.strictEqual(m.limite_bytes, 512 * MB);
  assert.strictEqual(m.livre_bytes, 500 * MB);
  assert.strictEqual(m.percentual, 2.3);
  assert.strictEqual(m.cor, 'verde');
  assert.strictEqual(m.documentos, 7);
  assert.strictEqual(m.pedacos, 1900);
});
ok('amarelo a partir de 70% e vermelho a partir de 90%', () => {
  assert.strictEqual(montarMarcador({ dataSize: 400 * MB, indexSize: 0 }, {}).cor, 'amarelo');
  assert.strictEqual(montarMarcador({ dataSize: 500 * MB, indexSize: 0 }, {}).cor, 'vermelho');
});
ok('sem titulo nenhum na resposta, so numeros', () => {
  const m = montarMarcador({ dataSize: MB, indexSize: 0 }, { documentos: 1 });
  assert.ok(!('titulo' in m) && !('documentos_lista' in m));
  assert.strictEqual(typeof m.usado, 'string');
});
ok('stats vazio nao quebra e formata MB com virgula', () => {
  const m = montarMarcador(null, null);
  assert.strictEqual(m.usado_bytes, 0);
  assert.strictEqual(formatarMB(2.2 * MB), '2,2 MB');
});
console.log('marcador', n + '/' + n);
