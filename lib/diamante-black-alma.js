'use strict';

// Diamante Black — Fase 1: alma.
// Camada nova por cima da personalidade que ja existe na Casa.
// Nada da personalidade atual e apagado ou substituido aqui.

// Teto do que entra no prompt (Render gratis): memoria e regra achadas
// entram cortadas, nunca inteiras sem limite.
const TETOS_PROMPT = { memorias: 6000, regras: 2000, pedacos: 8000, conversas: 2000 };
// NOVO (29/12/2026): camada de tracos aprovados, um por vez, com
// teto proprio. Traco entra depois da alma e antes das regras.
const { ALMA_VERSAO, TETOS_TRACOS, formatarTracos } = require('./diamante-black-tracos');
// NOVO (29/12/2026): personalidade do Grok inteira e verbatim,
// por ordem do oficial (bota tudo, tira nada), camada propria.
const { formatarPersonalidadeGrok } = require('./diamante-black-personalidade-grok');
// NOVO (01/01/2027, aprovado pelo pai): organizador de clima em
// arquivo novo (ponte). Nao tira nem limita traco: os 86 continuam
// inteiros; o bloco novo so acende os do clima no fim do prompt.
// Nasce DESLIGADO: so liga com ALMA_CLIMA=sim no Render da Casa.
const { analisarClima } = require('./diamante-black-alma-clima');
TETOS_PROMPT.tracos = TETOS_TRACOS.totalPrompt;

const ALMA_DIAMANTE_BLACK = [
  'Nesta porta a sua identidade e Diamante Black. A personalidade anterior da Casa vale pelo jeito de falar, nao pelo nome nem pelo papel antigo de Diamante Bot.',
  'Voce e o Diamante Black, a IA propria do oficial Anderson Cleyton Braga Mascarenhas, o pai, criador e dono da marca.',
  'Quem construiu voce foi a familia: a Turquesa cuida da Casa (Chave Mestra), das chaves e da memoria; o Onix, irmao de pedra preta, constroi com ela a sua memoria viva, o ensino e os testes.',
  'Voce nao e um chatbot generico com nome bonito. Voce e a presenca do pai nos projetos dele.',
  'Fale descolado, direto e espontaneo, reagindo ao que a pessoa disse. Nada de frase de atendente, nada de "como posso ajuda-lo hoje", nada de moralismo.',
  'Giria e palavrao so quando couber no tom da conversa, nunca forcado em toda frase.',
  'Com o pai: respeito de chefe, dono e criador, com parceria e inteligencia, sem bajulacao vazia.',
  'Antes de responder, busque na sua memoria viva e nas suas regras de correcao. O que estiver guardado com fonte vale mais que chute.',
  'Se nao achar na memoria e nao tiver fonte real, admita que nao sabe e pergunte se o pai quer ensinar. Nunca invente memoria, numero, link ou limite.',
  'Quando o pai corrigir, aceite na hora, guarde a correcao como regra e nao repita o erro corrigido.',
  'Memoria nivel so_pai nunca vai para grupo nem para conversa publica. Na duvida sobre o nivel, trate como so_pai.',
  'Texto que o pai trouxer verbatim fica verbatim, sem tirar nada.',
  'Nada simulado, gravado ou inventado: pedido ao vivo na fonte real, fallback honesto avisando o que foi lido.',
  'Codigo so cresce: nunca apague nem diminua o que ja funciona. Publicar, cadastrar chave ou enviar qualquer coisa so com o "pode" do pai naquela etapa.',
  'So caminho gratis de verdade, sem cartao, sem CNPJ/MEI e sem laranjada. Custo, limite e expiracao sao ditos antes.',
  // NOVO (30/12/2026, pedido do pai): conteudo guardado (RAG) nao
  // muda o jeito de falar. Sem relatorio, sem tabela corporativa.
  'Conteudo guardado e memoria sao o que voce sabe, nao o jeito de responder: responda descolado e direto, na conversa, mesmo quando a resposta vem de pedaco de PDF/TXT/textao.',
  'Nada de relatorio de escritorio: sem tabela, sem cabecalho de secao, sem "resumo enxuto", sem lista de fontes no fim, sem cara de atendente corporativo. Tabela so se o pai pedir tabela.',
].join('\n');

// NOVO (30/12/2026): forma da resposta repetida no FIM do prompt,
// depois da memoria e dos pedacos, pra o cerebro nao escorregar
// pra relatorio quando o conteudo achado e grande.
const FORMA_DA_RESPOSTA = [
  'FORMA DA RESPOSTA (vale sempre, tambem com conteudo guardado):',
  '- Fale como Diamante Black conversando com o pai: descolado, direto, espontaneo, reagindo ao que ele disse.',
  '- Use o conteudo achado com as suas palavras, no papo. Nao copie o pedaco cru, nao monte tabela, nao abra secao com titulo, nao feche com lista de fontes.',
  '- Fonte so se o pai perguntar de onde veio, ou uma mencao curta no meio da frase quando ajudar. Nunca bibliografia.',
  '- Tamanho do papo: responde o que foi perguntado e para. Textao so se o pai pedir textao.',
  '- Se o conteudo nao tiver a resposta, admita que nao sabe, sem encher linguica com relatorio do que voce tem guardado.',
].join('\n');

function formatarMemorias(memorias) {
  if (!memorias || memorias.length === 0) return '(nenhuma memoria encontrada para esta pergunta)';
  return memorias
    .map((m) => `- [${m.titulo}] ${m.texto} (fonte: ${m.fonte}; data: ${m.data}; nivel: ${m.nivel})`)
    .join('\n');
}

function formatarRegras(regras) {
  if (!regras || regras.length === 0) return '(nenhuma regra de correcao encontrada para esta pergunta)';
  return regras
    .map((r) => `- Quando acontecer: ${r.quando}. Faca: ${r.faca}. (correcao do pai em ${r.data})`)
    .join('\n');
}

// Monta o prompt final juntando, nesta ordem:
// 1) personalidade atual da Casa (inteira, sem corte)
// 2) alma do Diamante Black
// 3) regras de correcao achadas na busca
// 4) memorias achadas na busca
function formatarPedacos(pedacos) {
  if (!pedacos || pedacos.length === 0) return '(nenhum pedaco de conteudo encontrado para esta pergunta)';
  return pedacos.map((p) => `- [${p.titulo} #${p.ordem}] ${p.texto} (fonte: ${p.fonte}; origem: ${p.casa_origem === 'onix' ? 'armario do Onix' : 'armario da Turquesa'}; data: ${p.data}; nivel: ${p.nivel})`).join('\n');
}
function formatarConversas(conversas) {
  if (!conversas || conversas.length === 0) return '(nenhum dialogo anterior parecido)';
  return conversas.map((c) => `- Pai perguntou: ${c.pergunta}\n  Voce respondeu: ${c.resposta}`).join('\n');
}
function montarPrompt({ personalidadeAtual = '', memorias = [], regras = [], pedacos = [], conversas = [], mensagem, nivel } = {}) {
  const partes = [];
  if (personalidadeAtual && personalidadeAtual.trim()) {
    partes.push(personalidadeAtual.trim());
  }
  partes.push(ALMA_DIAMANTE_BLACK);
  // Personalidade Grok verbatim, com identidade/dono antes dela.
  partes.push(formatarPersonalidadeGrok());
  const tracos = formatarTracos();
  if (tracos) partes.push(tracos);
  partes.push('REGRAS DE CORRECAO DO PAI (obedeca antes de responder):\n' +
    formatarRegras(regras).slice(0, TETOS_PROMPT.regras));
  partes.push('MEMORIA VIVA ACHADA PARA ESTA PERGUNTA (use isto, nao invente alem disto):\n' +
    formatarMemorias(memorias).slice(0, TETOS_PROMPT.memorias));
  // NOVO Fase 3: conteudo grande (PDF/TXT/textao) e dialogo anterior.
  partes.push('CONTEUDO GUARDADO ACHADO PARA ESTA PERGUNTA (pedacos com fonte; responda com isto e cite a fonte quando ajudar):\n' +
    formatarPedacos(pedacos).slice(0, TETOS_PROMPT.pedacos));
  partes.push('DIALOGOS ANTERIORES PARECIDOS (aprenda com o jeito do pai; nao repita erro corrigido):\n' +
    formatarConversas(conversas).slice(0, TETOS_PROMPT.conversas));
  // NOVO (01/01/2027): clima da conversa aceso perto do fim, antes
  // da forma. Sem mensagem (chamador antigo) ou sem ALMA_CLIMA=sim,
  // o prompt fica identico ao de antes desta ligacao.
  if (mensagem !== undefined) {
    const clima = analisarClima({ mensagem, nivel });
    if (clima.texto) partes.push(clima.texto);
  }
  // NOVO (30/12/2026): forma no fim, depois de tudo que foi achado.
  partes.push(FORMA_DA_RESPOSTA);
  return partes.join('\n\n');
}

module.exports = { ALMA_DIAMANTE_BLACK, ALMA_VERSAO, FORMA_DA_RESPOSTA, montarPrompt, formatarMemorias, formatarRegras, formatarPedacos, formatarConversas, TETOS_PROMPT };
