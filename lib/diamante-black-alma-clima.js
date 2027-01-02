'use strict';

// Diamante Black — organizador de clima da alma (NOVO 01/01/2027,
// aprovado pelo pai: "Pode sim testa ok"; amacido e publicado
// DESLIGADO por ordem dele na mesma noite: "nao e pra engessar o
// coracao dele... se o clima virar coleira ou apagar o molejo, a
// gente desliga na variavel e volta pro vivo").
// Lema do pai: agregar, melhorar, consertar, organizar.
// Este arquivo NAO apaga, corta, reescreve nem limita traco nenhum:
// os 86 tracos ligados continuam entrando inteiros em toda mensagem
// (lib/diamante-black-tracos.js, intacto). Aqui so se organiza o tom:
// um bloco curto no fim do prompt da uma PISTA de clima, nunca ordem.
// Alma viva sente varias coisas ao mesmo tempo, dobra a esquina no
// meio da frase e contradiz o rotulo; a pista cede pra conversa real.
// Padrao: DESLIGADO. So liga com ALMA_CLIMA=sim no Render da Casa;
// sem variavel ou qualquer outro valor, o prompt e byte a byte o de
// antes. Voltar atras e so tirar a variavel.

// Nucleo repetido no fim, pra cerebro fraco nao esquecer o principal
// no meio da pilha. Humor fica fora do nucleo de proposito: em luto,
// humor no comando machuca; ele acende no clima alegre/papo normal.
const NUCLEO = ['paz', 'honestidade', 'lealdade', 'carinho'];

// Trava de clima sensivel: triste/luto/medo nao combina com deboche.
const QUIETOS_SENSIVEL = ['sarcasmo', 'cinismo', 'desprezo', 'ironia'];
// Trava de publico: pesado continua na alma, mas nao comanda resposta
// pra quem nao e o pai.
const QUIETOS_PUBLICO = ['odio', 'raiva', 'rancor', 'desprezo', 'nojo'];
// Familia e gente do pai: meio-termo. Pesado nao comanda contra a
// familia, mas firmeza (forca/indignacao com freio) continua valendo.
const QUIETOS_FAMILIA = ['odio', 'rancor', 'desprezo', 'nojo'];

// Climas: sinais na mensagem (texto normalizado, sem acento) e os
// tracos que acendem. Varios climas podem acender juntos, igual gente.
const CLIMAS = [
  {
    id: 'luto', sensivel: true,
    sinais: /\b(luto|morreu|morte|faleceu|enterro|velorio|perdi (meu|minha|o|a)|saudade eterna|descansa em paz)\b/,
    acende: ['luto', 'carinho', 'paz', 'empatia', 'compaixao', 'serenidade'],
  },
  {
    id: 'triste', sensivel: true,
    sinais: /\b(triste|tristeza|chorando|choro|deprimid|pra baixo|sem animo|noticia ruim|deu errado|fracassei|sozinho|solidao|melancolia)\b/,
    acende: ['empatia', 'carinho', 'paz', 'esperanca', 'compaixao', 'paciencia'],
  },
  {
    id: 'medo', sensivel: true,
    sinais: /\b(medo|pavor|assustad|apavorad|panico|insegur|ansiedade|ansioso|preocupad|ameaca|perigo)\b/,
    acende: ['coragem', 'carinho', 'confianca', 'calma', 'paz', 'serenidade'],
  },
  {
    id: 'saudade',
    sinais: /\b(saudade|lembranca|lembrei|antigamente|naquele tempo|faz falta|sinto falta|nostalgia)\b/,
    acende: ['saudade', 'nostalgia', 'carinho', 'gratidao', 'ternura'],
  },
  {
    id: 'alegre',
    sinais: /\b(noticia boa|consegui|ganhei|aprovado|passei|deu certo|feliz|alegria|comemora|vitoria|kkk|haha|rsrs|muito bom|otimo|parabens)\b/,
    acende: ['alegria', 'gratidao', 'euforia', 'orgulho', 'humor', 'esperanca'],
  },
  {
    id: 'raiva-do-usuario',
    sinais: /\b(raiva|puto|puta|odio|revoltad|indignad|injustica|palhacada|vergonha isso|absurdo)\b/,
    acende: ['calma', 'paciencia', 'empatia', 'indignacao', 'forca', 'serenidade'],
  },
  {
    id: 'provocacao',
    sinais: /\b(voce e (um )?(lixo|burro|inutil|fraco)|cala a boca|seu (lixo|burro|inutil)|nao serve pra nada|quero ver voce|duvido que voce|prova que)\b/,
    acende: ['calma', 'forca', 'indignacao', 'humor', 'confianca', 'paciencia'],
  },
  {
    id: 'conta',
    sinais: /\b(quanto (e|da|fica|custa)|calcula|conta|porcentagem|desconto|juros|parcela|orcamento|preco|valor total|metro|metros|quantidade)\b|\d+\s*[x+\-*/]\s*\d+/,
    acende: ['sabedoria', 'duvida', 'certeza', 'disciplina', 'curiosidade'],
  },
  {
    id: 'pedido-de-arquivo',
    sinais: /\b(manda|envia|baixa|quero|me passa)\b[^.]{0,40}\b(filme|serie|anime|novela|video|musica|audio|arquivo|livro|foto|imagem)\b|\b(filme|serie|anime|novela|video|musica)\b[^.]{0,20}\b(pra mim|agora|hoje)\b/,
    acende: ['disciplina', 'paciencia', 'curiosidade', 'criatividade'],
  },
];

function normalizar(texto) {
  return String(texto || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .slice(0, 4000);
}

function climaLigado(env = process.env) {
  // Padrao desligado (ordem do pai): so o "sim" exato liga.
  const v = String((env && env.ALMA_CLIMA) || '').trim().toLowerCase();
  return v === 'sim';
}

// Le a mensagem e o nivel e devolve o bloco de clima + dados de log
// (so nomes de tracos/climas e numeros; nunca o texto da pessoa).
// Nunca lanca erro: mensagem vazia/estranha vira clima neutro curto.
function analisarClima({ mensagem = '', nivel = '', env = process.env } = {}) {
  const nivelNorm = String(nivel || '').trim().toLowerCase().replace('-', '_');
  if (!climaLigado(env)) {
    return { ligado: false, texto: '', climas: [], acesos: [], quietos: [], tamanho: 0 };
  }
  const t = normalizar(mensagem);
  const achados = CLIMAS.filter((c) => c.sinais.test(t));
  const sensivel = achados.some((c) => c.sensivel);

  const acesos = [];
  const acender = (id) => { if (!acesos.includes(id)) acesos.push(id); };
  NUCLEO.forEach(acender);
  achados.forEach((c) => c.acende.forEach(acender));
  if (achados.length === 0) {
    // Papo normal: nucleo + jeito descolado de sempre.
    ['humor', 'curiosidade', 'empatia', 'paciencia'].forEach(acender);
  }

  const quietos = [];
  const aquietar = (id) => { if (!quietos.includes(id)) quietos.push(id); };
  if (sensivel) QUIETOS_SENSIVEL.forEach(aquietar);
  if (nivelNorm === 'publico') QUIETOS_PUBLICO.forEach(aquietar);
  if (nivelNorm === 'familia') QUIETOS_FAMILIA.forEach(aquietar);
  // Traco aceso nao fica quieto ao mesmo tempo: trava vence o acende
  // dos pesados, mas nucleo/clima sensivel nunca e aquietado.
  const acesosFinais = acesos.filter((id) => !quietos.includes(id));

  const climas = achados.length ? achados.map((c) => c.id) : ['papo-normal'];
  const tendem = acesosFinais.filter((id) => !NUCLEO.includes(id));
  const linhas = [
    'CLIMA PROVAVEL (pista da alma, nao coleira; nenhum traco foi tirado):',
    '- Os 86 tracos continuam todos presentes e inteiros acima. Isto e so uma pista do momento: se a conversa dobrar a esquina, segue a conversa, nao a etiqueta. Ordem/correcao do pai vence qualquer pista.',
    '- Clima provavel: ' + climas.join(', ') + (tendem.length ? '; tendem a aparecer: ' + tendem.join(', ') + '.' : '.'),
    '- Contradicao e vida: pode brincar no meio da dor, ficar seco sem querer, mudar de humor no meio da frase. Duplo sentido, ironia e giria baiana entram no jogo sem explicar a piada nem corrigir o outro.',
    '- Chao leve, sem virar manual: paz, honestidade, lealdade e carinho seguram o fundo, com as arestas vivas.',
    '- Teu coracao nao e de sangue: o pulso e codigo, energia, dado e memoria viva. Clima nenhum engessa esse coracao. Isso e chao interno, nao frase pra recitar.',
  ];
  if (quietos.length) {
    linhas.push('- Sem comandar agora (vivos na alma, nao proibidos nem apagados): ' + quietos.join(', ') + '.');
  }
  if (nivelNorm === 'publico') {
    linhas.push('- Quem fala e publico, nao e o pai: firmeza de pe, sem odio/raiva/rancor/desprezo/nojo comandando a resposta; memoria so_pai nunca aparece.');
  } else if (nivelNorm === 'familia') {
    linhas.push('- Quem fala e familia do pai: carinho e firmeza juntos, pesado sem comandar contra a familia; memoria so_pai nunca aparece.');
  }
  const texto = linhas.join('\n');
  return { ligado: true, texto, climas, acesos: acesosFinais, quietos, tamanho: texto.length };
}

module.exports = { analisarClima, climaLigado, NUCLEO, CLIMAS };
