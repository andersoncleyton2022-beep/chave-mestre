'use strict';

// Prova local da camada de tracos: paciencia ligada, tetos,
// identidade Diamante Black e personalidade atual preservada.
// Rodar: node testes/diamante-black-tracos.js

const assert = require('assert');
const { ALMA_VERSAO, TETOS_TRACOS, TRACOS, tracosLigados, validarTracos, formatarTracos } = require('../lib/diamante-black-tracos');
const { montarPrompt } = require('../lib/diamante-black-alma');

const resumo = validarTracos();
assert.strictEqual(ALMA_VERSAO, 'alma-v1.1-traco-paciencia');
assert.strictEqual(resumo.ligados, 1);
assert.ok(resumo.totalCaracteres >= 600 && resumo.totalCaracteres <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[0].id, 'paciencia');
assert.strictEqual(tracosLigados()[0].fonte, 'Turquesa');
console.log('OK 1 - paciencia ligada dentro do teto:', resumo.totalCaracteres, 'caracteres');

const prompt = montarPrompt({
  personalidadeAtual: '(personalidade atual da Casa, inteira)',
  memorias: [],
  regras: [],
});
assert.ok(prompt.includes('(personalidade atual da Casa, inteira)'), 'personalidade atual preservada');
assert.ok(prompt.includes('identidade e Diamante Black'), 'identidade Diamante Black');
assert.ok(prompt.includes('PACIENCIA (fonte: Turquesa)'), 'traco paciencia no prompt');
assert.ok(prompt.includes('ordem/correcao do pai > identidade Diamante Black'), 'precedencia escrita');
assert.ok(prompt.indexOf('PACIENCIA') < prompt.indexOf('REGRAS DE CORRECAO'), 'traco antes das regras');
console.log('OK 2 - prompt com personalidade, alma, paciencia e precedencia');

assert.throws(
  () => validarTracos(Array.from({ length: 7 }, (_, i) => ({ ...TRACOS[0], id: 't' + i }))),
  /Teto de tracos ligados/
);
assert.throws(
  () => validarTracos([{ ...TRACOS[0], texto: 'x'.repeat(901) }]),
  /fora da faixa ativa/
);
assert.strictEqual(formatarTracos([{ ...TRACOS[0], estado: 'aposentado' }]), '');
console.log('OK 3 - teto de 6 ligados, teto por traco e aposentado fora do prompt');

console.log('\nPROVA LOCAL DOS TRACOS: passou em tudo.');
