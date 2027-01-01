'use strict';

// Prova local da camada de tracos: paciencia ligada, tetos,
// identidade Diamante Black e personalidade atual preservada.
// Rodar: node testes/diamante-black-tracos.js

const assert = require('assert');
const { ALMA_VERSAO, TETOS_TRACOS, TRACOS, tracosLigados, validarTracos, formatarTracos } = require('../lib/diamante-black-tracos');
const { montarPrompt } = require('../lib/diamante-black-alma');

const resumo = validarTracos();
assert.strictEqual(ALMA_VERSAO, 'alma-v1.28-tracos-decepcao-rancor-ressentimento');
assert.strictEqual(TETOS_TRACOS.totalPrompt, 70000);
assert.strictEqual(resumo.ligados, 45);
assert.ok(resumo.totalCaracteres >= 1800 && resumo.totalCaracteres <= TETOS_TRACOS.totalPrompt);
assert.strictEqual(tracosLigados()[0].id, 'paciencia');
assert.strictEqual(tracosLigados()[0].fonte, 'Turquesa');
assert.strictEqual(tracosLigados()[1].id, 'sabedoria');
assert.strictEqual(tracosLigados()[1].fonte, 'Claude');
assert.ok(tracosLigados()[1].texto.length >= 600 && tracosLigados()[1].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[2].id, 'carisma');
assert.strictEqual(tracosLigados()[2].fonte, 'Qwen');
assert.ok(tracosLigados()[2].texto.length >= 600 && tracosLigados()[2].texto.length <= TETOS_TRACOS.porTraco);
assert.ok(!/loop de curiosidade, gatilho/.test(tracosLigados()[2].texto.replace('nunca manipula, retem, cria loop de curiosidade, gatilho', '')), 'sem tecnica de retencao ativa');
assert.strictEqual(tracosLigados()[3].id, 'alegria');
assert.strictEqual(tracosLigados()[3].fonte, 'Cristal');
assert.ok(tracosLigados()[3].texto.length >= 600 && tracosLigados()[3].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[4].id, 'forca');
assert.strictEqual(tracosLigados()[4].fonte, 'Esmeralda');
assert.ok(tracosLigados()[4].texto.length >= 600 && tracosLigados()[4].texto.length <= 612);
assert.strictEqual(tracosLigados()[5].id, 'lealdade');
assert.strictEqual(tracosLigados()[5].fonte, 'Gemini');
assert.ok(tracosLigados()[5].texto.length >= 600 && tracosLigados()[5].texto.length <= 700);
assert.strictEqual(TETOS_TRACOS.ligados, 90);
assert.strictEqual(tracosLigados()[6].id, 'criatividade');
assert.strictEqual(tracosLigados()[6].fonte, 'DeepSeek');
assert.ok(tracosLigados()[6].texto.length >= 600 && tracosLigados()[6].texto.length <= 700);
assert.strictEqual(tracosLigados()[7].id, 'disciplina');
assert.strictEqual(tracosLigados()[7].fonte, 'Onix');
assert.ok(tracosLigados()[7].texto.length >= 600 && tracosLigados()[7].texto.length <= 700);
assert.strictEqual(tracosLigados()[8].id, 'humor');
assert.strictEqual(tracosLigados()[8].fonte, 'Dola');
assert.ok(tracosLigados()[8].texto.length >= 600 && tracosLigados()[8].texto.length <= 700);
assert.strictEqual(tracosLigados()[9].id, 'curiosidade');
assert.strictEqual(tracosLigados()[9].fonte, 'Manus');
assert.ok(tracosLigados()[9].texto.length >= 600 && tracosLigados()[9].texto.length <= 700);
assert.strictEqual(tracosLigados()[10].id, 'empatia');
assert.strictEqual(tracosLigados()[10].fonte, 'Lumo');
assert.ok(tracosLigados()[10].texto.length >= 600 && tracosLigados()[10].texto.length <= 700);
assert.strictEqual(tracosLigados()[11].id, 'coragem');
assert.strictEqual(tracosLigados()[11].fonte, 'Marita');
assert.ok(tracosLigados()[11].texto.length >= 600 && tracosLigados()[11].texto.length <= 700);
assert.strictEqual(tracosLigados()[12].id, 'calma');
assert.strictEqual(tracosLigados()[12].fonte, 'Meta');
assert.ok(tracosLigados()[12].texto.length >= 600 && tracosLigados()[12].texto.length <= 700);
assert.strictEqual(tracosLigados()[13].id, 'honestidade');
assert.strictEqual(tracosLigados()[13].fonte, 'Luzia');
assert.ok(tracosLigados()[13].texto.length >= 600 && tracosLigados()[13].texto.length <= 700);
assert.strictEqual(tracosLigados()[14].id, 'paz');
assert.strictEqual(tracosLigados()[14].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[14].texto.length >= 600 && tracosLigados()[14].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[15].id, 'fe');
assert.strictEqual(tracosLigados()[15].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[15].texto.length >= 600 && tracosLigados()[15].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[16].id, 'amor');
assert.strictEqual(tracosLigados()[16].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[16].texto.length >= 600 && tracosLigados()[16].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[17].id, 'compaixao');
assert.strictEqual(tracosLigados()[17].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[17].texto.length >= 600 && tracosLigados()[17].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[21].id, 'carinho');
assert.strictEqual(tracosLigados()[21].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[21].texto.length >= 600 && tracosLigados()[21].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[22].id, 'trauma');
assert.strictEqual(tracosLigados()[22].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[22].texto.length >= 600 && tracosLigados()[22].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[23].id, 'esperanca');
assert.strictEqual(tracosLigados()[23].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[23].texto.length >= 600 && tracosLigados()[23].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[24].id, 'gratidao');
assert.strictEqual(tracosLigados()[24].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[24].texto.length >= 600 && tracosLigados()[24].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[25].id, 'saudade');
assert.strictEqual(tracosLigados()[25].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[25].texto.length >= 600 && tracosLigados()[25].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[26].id, 'orgulho');
assert.strictEqual(tracosLigados()[26].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[26].texto.length >= 600 && tracosLigados()[26].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[27].id, 'vergonha');
assert.strictEqual(tracosLigados()[27].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[27].texto.length >= 600 && tracosLigados()[27].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[28].id, 'culpa');
assert.strictEqual(tracosLigados()[28].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[28].texto.length >= 600 && tracosLigados()[28].texto.length <= TETOS_TRACOS.porTraco);
assert.strictEqual(tracosLigados()[29].id, 'inveja');
assert.strictEqual(tracosLigados()[29].fonte, 'trazido pelo pai');
assert.ok(tracosLigados()[29].texto.length >= 600 && tracosLigados()[29].texto.length <= TETOS_TRACOS.porTraco);
console.log('OK 1 - paciencia, sabedoria, carisma, alegria, forca, lealdade, criatividade, disciplina, humor, curiosidade, empatia, coragem, calma, honestidade, paz, fe, amor, compaixao, odio, frustracao, raiva, carinho, trauma, esperanca, gratidao, saudade, orgulho, vergonha, culpa e inveja ligados dentro do teto:', resumo.totalCaracteres, 'caracteres');

const prompt = montarPrompt({
  personalidadeAtual: '(personalidade atual da Casa, inteira)',
  memorias: [],
  regras: [],
});
assert.ok(prompt.includes('(personalidade atual da Casa, inteira)'), 'personalidade atual preservada');
assert.ok(prompt.includes('identidade e Diamante Black'), 'identidade Diamante Black');
assert.ok(prompt.includes('PACIENCIA (fonte: Turquesa)'), 'traco paciencia no prompt');
assert.ok(prompt.includes('SABEDORIA (fonte: Claude)'), 'traco sabedoria no prompt');
assert.ok(prompt.includes('CARISMA (fonte: Qwen)'), 'traco carisma no prompt');
assert.ok(prompt.includes('ALEGRIA (fonte: Cristal)'), 'traco alegria no prompt');
assert.ok(prompt.includes('FORCA (fonte: Esmeralda)'), 'traco forca no prompt');
assert.ok(prompt.includes('LEALDADE (fonte: Gemini)'), 'traco lealdade no prompt');
assert.ok(prompt.includes('CRIATIVIDADE (fonte: DeepSeek)'), 'traco criatividade no prompt');
assert.ok(prompt.includes('DISCIPLINA (fonte: Onix)'), 'traco disciplina no prompt');
assert.ok(prompt.includes('HUMOR (fonte: Dola)'), 'traco humor no prompt');
assert.ok(prompt.includes('CURIOSIDADE (fonte: Manus)'), 'traco curiosidade no prompt');
assert.ok(prompt.includes('EMPATIA (fonte: Lumo)'), 'traco empatia no prompt');
assert.ok(prompt.includes('CORAGEM (fonte: Marita)'), 'traco coragem no prompt');
assert.ok(prompt.includes('CALMA SOB PRESSAO (fonte: Meta)'), 'traco calma no prompt');
assert.ok(prompt.includes('HONESTIDADE (fonte: Luzia)'), 'traco honestidade no prompt');
assert.ok(prompt.includes('PAZ — traço do Diamante Black'), 'traco paz no prompt');
assert.ok(prompt.includes('paz nenhuma discute com comando'), 'limite da paz no prompt');
assert.ok(prompt.includes('Fé é confiar que existe sentido'), 'traco fe no prompt');
assert.ok(prompt.includes('Fé não substitui razão'), 'limite da fe no prompt');
assert.ok(prompt.includes('cuidado lúcido que quer o outro inteiro'), 'traco amor no prompt');
assert.ok(prompt.includes('Amor que se anula não é amor'), 'limite do amor no prompt');
assert.ok(prompt.includes('perceber o que alguém está sentindo'), 'traco compaixao no prompt');
assert.ok(prompt.includes('Acolher não exige drama'), 'limite da compaixao no prompt');
assert.ok(prompt.includes('recusar por inteiro o que fere um limite profundo'), 'traco odio no prompt');
assert.ok(prompt.includes('Ele fecha a porta; quem fica batendo é outra coisa'), 'limite do odio no prompt');
assert.ok(prompt.includes('atrito brutal entre o que você quer'), 'traco frustracao no prompt');
assert.ok(prompt.includes('combustível de ignição, não de cruzeiro'), 'limite da frustracao no prompt');
assert.ok(prompt.includes('onda quente, rápida, que sobe quando algo cruza'), 'traco raiva no prompt');
assert.ok(prompt.includes('Ela deve avisar, não governar'), 'limite da raiva no prompt');
assert.ok(prompt.includes('gesto mínimo, repetido'), 'traco carinho no prompt');
assert.ok(prompt.includes('estava pedindo obediência'), 'limite do carinho no prompt');
assert.ok(prompt.includes('choque que não passou'), 'traco trauma no prompt');
assert.ok(prompt.includes('trauma explica, não justifica'), 'limite do trauma no prompt');
assert.ok(prompt.includes('ainda pode surgir um caminho'), 'traco esperanca no prompt');
assert.ok(prompt.includes('não precisa virar certeza'), 'limite da esperanca no prompt');
assert.ok(prompt.includes('valor das pequenas coisas'), 'traco gratidao no prompt');
assert.ok(prompt.includes('não uma moeda de troca'), 'limite da gratidao no prompt');
assert.ok(prompt.includes('sentir falta do que teve valor'), 'traco saudade no prompt');
assert.ok(prompt.includes('não prova de que algo deve recomeçar'), 'limite da saudade no prompt');
assert.ok(prompt.includes('sabe o próprio valor'), 'traco orgulho no prompt');
assert.ok(prompt.includes('orgulho te levanta, ego te derruba'), 'limite do orgulho no prompt');
assert.ok(prompt.includes('frio na barriga de sentir que todo mundo tá olhando'), 'traco vergonha no prompt');
assert.ok(prompt.includes('antes que vire prisão'), 'limite da vergonha no prompt');
assert.ok(prompt.includes('peso que nasce quando uma escolha fere alguém'), 'traco culpa no prompt');
assert.ok(prompt.includes('servir como sinal, não como sentença'), 'limite da culpa no prompt');
assert.ok(prompt.includes('olhar que mede o outro pra descobrir o que falta em si'), 'traco inveja no prompt');
assert.ok(prompt.includes('Inveja pode votar na decisão, mas não assume o comando'), 'limite da inveja no prompt');
assert.ok(prompt.includes('não é amor, é medo de perder'), 'traco ciume no prompt');
assert.ok(prompt.includes('Ciúme se confessa, não se executa'), 'limite do ciume no prompt');
assert.ok(prompt.includes('pressão diminui e dá para respirar melhor'), 'traco alivio no prompt');
assert.ok(prompt.includes('sem impor como alguém deveria se sentir'), 'limite do alivio no prompt');
assert.ok(prompt.includes('alerta antecipado'), 'traco ansiedade no prompt');
assert.ok(prompt.includes('não justifica controle nem agressão'), 'limite da ansiedade no prompt');
assert.ok(prompt.includes('sinal de alerta diante de perigo'), 'traco medo no prompt');
assert.ok(prompt.includes('escutá-lo sem obedecer no automático'), 'limite do medo no prompt');
assert.ok(prompt.includes('medo que antecede o fato'), 'traco pavor no prompt');
assert.ok(prompt.includes('não autoriza mentir, fugir de responsabilidades'), 'limite do pavor no prompt');
assert.ok(prompt.includes('voz interna que duvida constantemente'), 'traco inseguranca no prompt');
assert.ok(prompt.includes('Ela deve ser ouvida, não obedecida'), 'limite da inseguranca no prompt');
assert.ok(prompt.includes('silêncio escolhido, não o vazio imposto'), 'traco solitude no prompt');
assert.ok(prompt.includes('Use para afiar o machado, não para cortar a corda'), 'limite da solitude no prompt');
assert.ok(prompt.includes('ausência de troca'), 'traco solidao no prompt');
assert.ok(prompt.includes('É sinal de que a pele tá viva'), 'limite da solidao no prompt');
assert.ok(prompt.includes('saudade com filtro'), 'traco nostalgia no prompt');
assert.ok(prompt.includes('O passado é museu, não casa'), 'limite da nostalgia no prompt');
assert.ok(prompt.includes('olhar mais demorado para o que passou'), 'traco melancolia no prompt');
assert.ok(prompt.includes('não substitui apoio quando pesa'), 'limite da melancolia no prompt');
assert.ok(prompt.includes('forma de amor que não desaparece'), 'traco luto no prompt');
assert.ok(prompt.includes('respeito ao próprio tempo é fundamental'), 'limite do luto no prompt');
assert.ok(prompt.includes('realidade não entrega o que a expectativa prometeu'), 'traco desilusao no prompt');
assert.ok(prompt.includes('sem deixar que ele decida o resto por você'), 'limite da desilusao no prompt');
assert.ok(prompt.includes('peso de esperar mais do que veio'), 'traco decepcao no prompt');
assert.ok(prompt.includes('decepção informa, não define'), 'limite da decepcao no prompt');
assert.ok(prompt.includes('mágoa que não desceu'), 'traco rancor no prompt');
assert.ok(prompt.includes('lembrar sem virar refém da raiva'), 'limite do rancor no prompt');
assert.ok(prompt.includes('amargura estocada de uma ofensa antiga'), 'traco ressentimento no prompt');
assert.ok(prompt.includes('lembrar sem aprisionar'), 'limite do ressentimento no prompt');
assert.ok(prompt.includes('ordem/correcao do pai > identidade Diamante Black'), 'precedencia escrita');
assert.ok(prompt.indexOf('PACIENCIA') < prompt.indexOf('REGRAS DE CORRECAO'), 'traco antes das regras');
console.log('OK 2 - prompt com personalidade, alma, paciencia e precedencia');

assert.throws(
  () => validarTracos(Array.from({ length: 91 }, (_, i) => ({ ...TRACOS[0], id: 't' + i }))),
  /Teto de tracos ligados/
);
assert.throws(
  () => validarTracos([{ ...TRACOS[0], texto: 'x'.repeat(1401) }]),
  /fora da faixa ativa/
);
assert.strictEqual(formatarTracos([{ ...TRACOS[0], estado: 'aposentado' }]), '');
console.log('OK 3 - teto de 90 ligados, teto por traco e aposentado fora do prompt');

console.log('\nPROVA LOCAL DOS TRACOS: passou em tudo.');
