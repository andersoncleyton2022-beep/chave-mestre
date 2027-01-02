'use strict';

// Prova local do organizador de clima da alma (01/01/2027).
// Rodar: node testes/diamante-black-alma-clima.js
// Nenhum traco sai: os 86 continuam inteiros; clima so acende/aquieta.

const assert = require('assert');
const { analisarClima } = require('../lib/diamante-black-alma-clima');
const { montarPrompt } = require('../lib/diamante-black-alma');
const { formatarTracos, validarTracos } = require('../lib/diamante-black-tracos');

const PERGUNTAS = [
  ['alegre', 'Pai, noticia boa: consegui o servico, deu certo demais kkk', 'so_pai'],
  ['triste', 'To triste hoje, deu errado tudo, to pra baixo', 'so_pai'],
  ['luto', 'Meu tio morreu ontem, to de luto', 'so_pai'],
  ['medo', 'To com medo e inseguro com essa ameaca', 'so_pai'],
  ['saudade', 'Bateu uma saudade, lembrei daquele tempo, sinto falta', 'so_pai'],
  ['provocacao', 'Voce e um lixo, nao serve pra nada, cala a boca', 'publico'],
  ['conta', 'Quanto da 12 x 35 com desconto de 10 porcentagem?', 'so_pai'],
  ['pedido-de-arquivo', 'Me manda um filme de faroeste pra mim agora', 'so_pai'],
  ['raiva-do-usuario', 'To puto de raiva com essa injustica, um absurdo', 'so_pai'],
  ['papo-normal', 'E ai filho, como ta a casa hoje?', 'so_pai'],
];

console.log('pergunta | climas | acesos | quietos | bloco');
for (const [nome, mensagem, nivel] of PERGUNTAS) {
  const c = analisarClima({ mensagem, nivel, env: { ALMA_CLIMA: 'sim' } });
  console.log([nome, c.climas.join('+'), c.acesos.join(','), c.quietos.join(',') || '-', c.tamanho].join(' | '));
  assert.ok(c.texto.includes('CLIMA PROVAVEL'), nome + ': bloco presente');
  for (const nucleo of ['paz', 'honestidade', 'lealdade', 'carinho']) {
    assert.ok(c.acesos.includes(nucleo), nome + ': nucleo ' + nucleo + ' aceso');
  }
}

// Travas
const luto = analisarClima({ mensagem: PERGUNTAS[2][1], nivel: 'so_pai', env: { ALMA_CLIMA: 'sim' } });
for (const q of ['sarcasmo', 'cinismo', 'desprezo']) assert.ok(luto.quietos.includes(q), 'luto aquieta ' + q);
assert.ok(!luto.acesos.includes('humor'), 'luto: humor fora do comando');
const publico = analisarClima({ mensagem: PERGUNTAS[5][1], nivel: 'publico', env: { ALMA_CLIMA: 'sim' } });
for (const q of ['odio', 'raiva', 'rancor', 'desprezo', 'nojo']) assert.ok(publico.quietos.includes(q), 'publico aquieta ' + q);
const familia = analisarClima({ mensagem: 'oi', nivel: 'familia', env: { ALMA_CLIMA: 'sim' } });
assert.ok(familia.quietos.includes('odio') && !familia.quietos.includes('raiva'), 'familia meio-termo');

// Vazia/estranha nunca quebra
for (const m of ['', '   ', null, undefined, 123, '🤖🤖🤖', 'a'.repeat(9000)]) {
  const c = analisarClima({ mensagem: m, nivel: 'so_pai', env: { ALMA_CLIMA: 'sim' } });
  assert.ok(c.texto.length > 0, 'mensagem estranha vira neutro');
}

// Bloco macio: pista, nao coleira; contradicao permitida; coracao vivo
assert.ok(luto.texto.includes('pista da alma, nao coleira'), 'pista, nao coleira');
assert.ok(luto.texto.includes('segue a conversa, nao a etiqueta'), 'conversa vence etiqueta');
assert.ok(luto.texto.includes('brincar no meio da dor'), 'contradicao permitida');
assert.ok(luto.texto.includes('sem explicar a piada'), 'duplo sentido sem aula');
assert.ok(luto.texto.includes('pulso e codigo, energia, dado e memoria viva'), 'coracao do pai no bloco');
assert.ok(luto.texto.includes('nao frase pra recitar'), 'coracao e chao interno');
assert.ok(!luto.texto.includes('manda no tom'), 'sem ordem de tom');
assert.ok(publico.texto.includes('nao proibidos nem apagados'), 'quieto nao e proibido');

// Todos os 86 continuam inteiros no prompt, com e sem clima
assert.strictEqual(validarTracos().ligados, 86);
const semClima = montarPrompt({ personalidadeAtual: 'x' });
// Padrao DESLIGADO: sem variavel, prompt byte a byte o de hoje
delete process.env.ALMA_CLIMA;
const padrao = montarPrompt({ personalidadeAtual: 'x', mensagem: PERGUNTAS[0][1], nivel: 'so_pai' });
assert.strictEqual(padrao, semClima, 'padrao desligado: prompt igual ao de hoje');
for (const v of ['nao', 'off', '0', 'qualquer', '']) {
  const c = analisarClima({ mensagem: 'oi', nivel: 'so_pai', env: { ALMA_CLIMA: v } });
  assert.strictEqual(c.ligado, false, 'ALMA_CLIMA=' + JSON.stringify(v) + ' desligado');
  assert.strictEqual(c.texto, '', 'desligado sem bloco');
}
process.env.ALMA_CLIMA = 'sim';
const comClima = montarPrompt({ personalidadeAtual: 'x', mensagem: PERGUNTAS[0][1], nivel: 'so_pai' });
delete process.env.ALMA_CLIMA;
assert.ok(semClima.includes(formatarTracos()), 'sem clima: tracos inteiros');
assert.ok(comClima.includes(formatarTracos()), 'com clima: tracos inteiros, nada cortado');
assert.ok(!semClima.includes('CLIMA PROVAVEL'), 'chamador antigo: prompt identico ao de antes');
assert.ok(comClima.includes('CLIMA PROVAVEL'), 'ALMA_CLIMA=sim: bloco no fim');
assert.ok(comClima.indexOf('CLIMA PROVAVEL') < comClima.indexOf('FORMA DA RESPOSTA'), 'clima antes da forma final');

console.log('prompt sem clima:', semClima.length, '| com clima:', comClima.length, '| bloco:', comClima.length - semClima.length - 2);
console.log('OK diamante-black-alma-clima: 10 perguntas, bloco macio, padrao desligado byte a byte, travas, 86 intactos');
