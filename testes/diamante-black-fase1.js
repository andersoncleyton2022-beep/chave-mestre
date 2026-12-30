'use strict';

// Prova local da Fase 1, sem MongoDB e sem cerebro de verdade:
// ensinar 3, perguntar de outro jeito, corrigir 1 e repetir,
// perguntar o que nao sabe, segurar memoria so_pai do publico,
// recusar segredo e fechar a porta sem chave.
// Rodar: node testes/teste-fase1.js

const assert = require('assert');
const { MemoriaDiamanteBlack, colecaoLocal } = require('../lib/diamante-black-memoria');
const { criarHandlers } = require('../routes/diamante-black');

function fakeRes() {
  return {
    statusCode: null,
    corpo: null,
    status(codigo) { this.statusCode = codigo; return this; },
    json(corpo) { this.corpo = corpo; return this; },
  };
}

async function main() {
  const memoria = new MemoriaDiamanteBlack({
    memorias: colecaoLocal(),
    regras: colecaoLocal(),
    conversas: colecaoLocal(),
  });

  // Cerebro de mentira so para o teste: devolve o que achou na memoria.
  const chamarCerebro = async ({ memorias }) =>
    memorias.length ? memorias.map((m) => m.texto).join(' ') : 'Isso eu ainda nao sei, pai.';

  const handlers = criarHandlers({
    memoria,
    chamarCerebro,
    personalidadeAtual: '(personalidade atual da Casa, inteira)',
    verificarChave: async (req) => {
      const chave = req.headers && req.headers['x-chave'];
      if (chave === 'chave-do-pai-teste') return { ok: true, nivel: 'so_pai', quem: 'pai' };
      if (chave === 'chave-publica-teste') return { ok: true, nivel: 'publico', quem: 'grupo' };
      return { ok: false };
    },
  });

  const comoPai = (body) => ({ headers: { 'x-chave': 'chave-do-pai-teste' }, body });
  const comoPublico = (body) => ({ headers: { 'x-chave': 'chave-publica-teste' }, body });

  // 1) Ensinar 3 coisas.
  for (const ensinamento of [
    { titulo: 'Quem e o pai', texto: 'O pai e Anderson, carpinteiro de forma de Muritiba-BA, criador da marca Diamante Black.', etiquetas: ['pai', 'anderson'] },
    { titulo: 'Regra do gratis', texto: 'So caminho gratis de verdade, sem cartao e sem CNPJ. Laranjada nao entra.', etiquetas: ['gratis', 'regra'] },
    { titulo: 'Segredo da familia', texto: 'A Casa e fechada: nao e venda e nao divulga link.', etiquetas: ['casa', 'fechada'] },
  ]) {
    const res = fakeRes();
    await handlers.ensinar(comoPai(ensinamento), res);
    assert.strictEqual(res.statusCode, 201, 'ensinar deveria guardar: ' + ensinamento.titulo);
  }
  console.log('OK 1 - ensinou 3 coisas, nivel so_pai por padrao');

  // 2) Perguntar de outro jeito e achar na memoria.
  let res = fakeRes();
  await handlers.conversar(comoPai({ mensagem: 'Quem criou a marca e de onde ele e?' }), res);
  assert.strictEqual(res.statusCode, 200);
  assert.ok(res.corpo.memorias_usadas.length >= 1, 'deveria usar memoria');
  assert.ok(res.corpo.resposta.includes('Anderson'), 'resposta deveria vir da memoria');
  console.log('OK 2 - perguntou de outro jeito e achou na memoria');

  // 3) Corrigir 1 e repetir a situacao: vale a versao nova, com regra.
  res = fakeRes();
  await handlers.corrigir(comoPai({
    titulo: 'Regra do gratis',
    textoCerto: 'So caminho gratis de verdade, sem cartao, sem CNPJ e sem MEI. Custo e limite ditos antes.',
    quando: 'aparecer cadastro novo',
    faca: 'conferir se e gratis de verdade no Brasil antes de guiar o pai',
  }), res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.corpo.memoria_nova.versao, 2);
  assert.ok(res.corpo.regra_criada, 'correcao deveria virar regra');
  res = fakeRes();
  await handlers.conversar(comoPai({ mensagem: 'Cadastro novo pedindo cartao, pode?' }), res);
  assert.ok(res.corpo.resposta.includes('sem MEI'), 'deveria responder com a versao corrigida');
  assert.ok(res.corpo.regras_usadas >= 1, 'deveria usar a regra de correcao');
  console.log('OK 3 - corrigiu, virou regra e nao repetiu o erro');

  // 4) Perguntar o que nao sabe: honestidade, sem inventar.
  res = fakeRes();
  await handlers.conversar(comoPai({ mensagem: 'Qual o placar do jogo de ontem em Marte?' }), res);
  assert.strictEqual(res.corpo.memorias_usadas.length, 0);
  assert.ok(res.corpo.resposta.includes('nao sei'), 'deveria admitir que nao sabe');
  console.log('OK 4 - nao sabe, admitiu, nao inventou');

  // 5) Memoria so_pai nao vaza para o publico.
  res = fakeRes();
  await handlers.conversar(comoPublico({ mensagem: 'A Casa e fechada? Divulga o link?' }), res);
  assert.strictEqual(res.corpo.memorias_usadas.length, 0, 'so_pai nao pode aparecer no publico');
  res = fakeRes();
  await handlers.listarMemoria(comoPublico({}), res);
  assert.strictEqual(res.corpo.total, 0, 'lista publica nao pode mostrar so_pai');
  console.log('OK 5 - memoria so_pai segurada do publico');

  // 6) Segredo nao entra na memoria.
  res = fakeRes();
  await handlers.ensinar(comoPai({ titulo: 'Chave', texto: 'api_key=abc123segredo' }), res);
  assert.strictEqual(res.statusCode, 400);
  console.log('OK 6 - segredo recusado');

  // 7) Sem chave, porta fechada. Publico nao ensina.
  res = fakeRes();
  await handlers.conversar({ headers: {}, body: { mensagem: 'oi' } }, res);
  assert.strictEqual(res.statusCode, 401);
  res = fakeRes();
  await handlers.ensinar(comoPublico({ titulo: 'X', texto: 'tentando ensinar' }), res);
  assert.strictEqual(res.statusCode, 403);
  console.log('OK 7 - sem chave nao entra; publico nao ensina');

  // 8) Listar memoria como pai: 3 ativas (a corrigida conta uma vez).
  res = fakeRes();
  await handlers.listarMemoria(comoPai({}), res);
  assert.strictEqual(res.corpo.total, 3);
  console.log('OK 8 - lista do pai com 3 memorias ativas');

  // 9) Regra so_pai nao aparece nem conta em conversa publica/familia.
  res = fakeRes();
  await handlers.conversar(comoPublico({ mensagem: 'Cadastro novo pedindo cartao, pode?' }), res);
  assert.strictEqual(res.corpo.regras_usadas, 0, 'regra so_pai nao pode contar no publico');
  const regrasFamilia = await memoria.buscarRegras('cadastro novo cartao', { nivel: 'familia' });
  assert.strictEqual(regrasFamilia.length, 0, 'regra so_pai nao pode aparecer para familia');
  const regrasPai = await memoria.buscarRegras('cadastro novo cartao', { nivel: 'so_pai' });
  assert.ok(regrasPai.length >= 1, 'regra so_pai tem que aparecer para o pai');
  console.log('OK 9 - regra so_pai segurada de familia e publico');

  // 10) Segredo recusado tambem na correcao e removido da conversa.
  res = fakeRes();
  await handlers.corrigir(comoPai({
    titulo: 'Regra do gratis',
    textoCerto: 'token=abc123segredo',
  }), res);
  assert.strictEqual(res.statusCode, 400, 'segredo na correcao tem que ser recusado');
  const conversaGuardada = await memoria.guardarConversa({
    quem: 'pai', nivel: 'so_pai',
    pergunta: 'minha senha=abc123segredo guarda ai',
    resposta: 'ok',
  });
  assert.ok(!conversaGuardada.pergunta.includes('abc123'), 'segredo nao pode ficar na conversa');
  assert.ok(conversaGuardada.expira_em, 'conversa guardada precisa de prazo');
  console.log('OK 10 - segredo barrado na correcao e na conversa, com prazo');

  // 11) Tetos respeitados: ensinamento grande, etiquetas e lista.
  res = fakeRes();
  await handlers.ensinar(comoPai({ titulo: 'Grande', texto: 'x'.repeat(4001) }), res);
  assert.strictEqual(res.statusCode, 400, 'ensinamento acima do teto tem que ser recusado');
  const comEtiquetas = await memoria.ensinar({
    titulo: 'Etiquetas', texto: 'teste de teto de etiquetas',
    etiquetas: Array.from({ length: 30 }, (_, i) => 'etiqueta' + i),
  });
  assert.ok(comEtiquetas.etiquetas.length <= 12, 'etiquetas tem teto');
  const listaResumida = await memoria.listar({ nivel: 'so_pai', limite: 999, resumida: true });
  assert.ok(listaResumida.length <= 50, 'lista tem teto');
  console.log('OK 11 - tetos de ensinamento, etiquetas e lista respeitados');

  // 12) Bug do Poco (30/12/2026): pergunta com a palavra do assunto
  // (trabalho/moro/aparelho) tem que achar a memoria com a palavra
  // do fato (carpinteiro/mora/celular), e so_pai nao vaza no publico.
  res = fakeRes();
  await handlers.ensinar(comoPai({
    titulo: 'Quem é o oficial',
    texto: 'O oficial Anderson Cleyton Braga Mascarenhas é carpinteiro de forma com mais de 13 anos de experiência, mora em Muritiba-BA e só tem o celular Poco C65, sem computador.',
    nivel: 'so_pai',
  }), res);
  assert.strictEqual(res.statusCode, 201);
  res = fakeRes();
  await handlers.conversar(comoPai({ mensagem: 'O que você sabe do meu trabalho, de onde eu moro e do meu aparelho?' }), res);
  assert.ok(res.corpo.memorias_usadas.length >= 1, 'pergunta de outro jeito tem que usar a memoria ensinada');
  assert.ok(res.corpo.resposta.includes('carpinteiro'), 'resposta deveria trazer o trabalho guardado');
  assert.ok(res.corpo.resposta.includes('Muritiba'), 'resposta deveria trazer onde mora');
  assert.ok(res.corpo.resposta.includes('Poco C65'), 'resposta deveria trazer o aparelho');
  res = fakeRes();
  await handlers.conversar(comoPublico({ mensagem: 'O que você sabe do meu trabalho, de onde eu moro e do meu aparelho?' }), res);
  assert.strictEqual(res.corpo.memorias_usadas.length, 0, 'memoria so_pai nao pode aparecer no publico nem pela ponte');
  console.log('OK 12 - pergunta de outro jeito acha a memoria; so_pai segurada do publico');

  console.log('\nPROVA LOCAL DA FASE 1: passou em tudo.');
}

main().catch((erro) => {
  console.error('FALHOU:', erro.message);
  process.exit(1);
});
