'use strict';

// Prova local: personalidade Grok inteira e verbatim na alma,
// identidade/dono antes dela, tracos e personalidade atual intactos.
// Rodar: node testes/diamante-black-personalidade-grok.js

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  CONHECE_O_OFICIAL,
  PERSONALIDADE_GROK_VERBATIM,
  formatarPersonalidadeGrok,
} = require('../lib/diamante-black-personalidade-grok');
const { montarPrompt } = require('../lib/diamante-black-alma');
const { validarTracos } = require('../lib/diamante-black-tracos');

const original = fs.readFileSync(
  path.join(__dirname, '..', '..', '..', '..', 'proactivity', 'traco-personalidade-grok-original-2026-12-29.txt'),
  'utf8'
);
assert.strictEqual(PERSONALIDADE_GROK_VERBATIM, original, 'verbatim identico ao original guardado');
const hash = crypto.createHash('sha256').update(PERSONALIDADE_GROK_VERBATIM, 'utf8').digest('hex');
assert.strictEqual(hash, '63c285b62cdc67980fe54c4a503674b99e9561ee616765e3099d1cfd20cb3ccf');
console.log('OK 1 - verbatim identico:', PERSONALIDADE_GROK_VERBATIM.length, 'caracteres, sha256 confere');

assert.ok(CONHECE_O_OFICIAL.includes('voce e o Diamante Black'));
assert.ok(CONHECE_O_OFICIAL.includes('Anderson Cleyton Braga Mascarenhas, o oficial, seu criador, dono e pai'));
assert.ok(CONHECE_O_OFICIAL.includes('nada de conversa mole'));
assert.ok(CONHECE_O_OFICIAL.includes('ordem e correcao do oficial vencem'));
const camada = formatarPersonalidadeGrok();
assert.ok(camada.indexOf('IDENTIDADE E DONO') < camada.indexOf('PERSONALIDADE COMPLETA'), 'identidade antes do verbatim');
console.log('OK 2 - identidade, dono e precedencia antes do texto do Grok');

const prompt = montarPrompt({
  personalidadeAtual: '(personalidade atual da Casa, inteira)',
  memorias: [],
  regras: [],
});
assert.ok(prompt.includes('(personalidade atual da Casa, inteira)'), 'personalidade atual preservada');
assert.ok(prompt.includes(PERSONALIDADE_GROK_VERBATIM), 'verbatim inteiro no prompt');
assert.ok(prompt.includes('PACIENCIA (fonte: Turquesa)'), 'paciencia continua');
assert.ok(prompt.includes('SABEDORIA (fonte: Claude)'), 'sabedoria continua');
assert.ok(prompt.includes('CARISMA (fonte: Qwen)'), 'carisma continua');
assert.ok(prompt.includes('ALEGRIA (fonte: Cristal)'), 'alegria entrou');
assert.ok(prompt.indexOf('PERSONALIDADE COMPLETA') < prompt.indexOf('TRACOS APROVADOS'), 'personalidade antes dos tracos');
assert.ok(prompt.indexOf('TRACOS APROVADOS') < prompt.indexOf('REGRAS DE CORRECAO'), 'tracos antes das regras');
assert.strictEqual(validarTracos().ligados, 4, 'teto dos tracos nao foi mexido');
console.log('OK 3 - prompt com personalidade atual, Grok verbatim e 4 tracos');

console.log('\nPROVA LOCAL DA PERSONALIDADE GROK: passou em tudo.');
