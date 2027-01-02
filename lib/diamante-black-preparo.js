'use strict';

// NOVO (02/01/2027, pode do pai): preparo em paralelo do Diamante
// Black. Arquivo novo, ponte: a rota so chama, nada da alma muda.
// Antes as buscas iam em fila (regras -> memorias -> pedacos ->
// conjunta Onix -> conversas) e o preparo custava a SOMA: no log
// real de 02/01, preparo 14-23s com cerebro de ~1s, e o lado do
// Onix desistia esperando ("travei") mesmo com a Casa respondendo.
// Agora as buscas independentes disparam juntas e o preparo custa
// perto da mais lenta. O que volta e o mesmo, na mesma ordem de
// montagem do prompt: regras da Casa + regras do Onix, memorias,
// pedacos da Casa, pedacos do Onix, conversas.
// Falha de uma busca nao derruba as outras nem a resposta: volta
// vazia, registrada em falhas (honesto, sem fingir que achou).
// Antes, falha em regras/memorias/pedacos/conversas derrubava a
// rota inteira com erro 500 e nenhuma resposta.
// Volta atras sem codigo: PREPARO_PARALELO=nao no Render da Casa
// volta pra fila antiga (medindo as etapas do mesmo jeito).

async function medirEtapa(nome, tempos, falhas, padrao, fn) {
  const inicio = Date.now();
  try {
    return await fn();
  } catch (erro) {
    falhas.push({ etapa: nome, erro: erro && erro.message ? erro.message : String(erro) });
    return typeof padrao === 'function' ? padrao(erro) : padrao;
  } finally {
    tempos[nome + '_ms'] = Date.now() - inicio;
  }
}

async function prepararBuscas({ memoria, buscarOnix = null, mensagem, nivel, env = process.env } = {}) {
  const tempos = {};
  const falhas = [];
  const etapas = [
    ['regras', [], () => memoria.buscarRegras(mensagem, { nivel })],
    ['memorias', [], () => memoria.buscar(mensagem, { nivel })],
    ['pedacos', [], () => (memoria.buscarPedacos ? memoria.buscarPedacos(mensagem, { nivel }) : [])],
    // Busca conjunta: pergunta tambem a casa do Onix (teto de 5s
    // desde 02/01/2027, pode do pai; BUSCA_ONIX_TETO_MS ajusta).
    // Falha la nao derruba a resposta daqui; vai dita em
    // busca_conjunta, sem fingir, igual a antes.
    ['conjunta', (erro) => ({ pedacosOnix: [], regrasOnix: [], buscaConjunta: { estado: 'falhou', pedacos_onix: 0, regras_onix: 0, erro: erro.message } }), async () => {
      if (typeof buscarOnix !== 'function') {
        return { pedacosOnix: [], regrasOnix: [], buscaConjunta: { estado: 'desligada', pedacos_onix: 0, regras_onix: 0 } };
      }
      const rOnix = await buscarOnix(mensagem, { nivel });
      const pedacosOnix = (rOnix && rOnix.pedacos) || [];
      const regrasOnix = (rOnix && Array.isArray(rOnix.regras)) ? rOnix.regras : [];
      return {
        pedacosOnix,
        regrasOnix,
        buscaConjunta: { estado: (rOnix && rOnix.estado) || 'falhou', motivo: (rOnix && rOnix.motivo) || null, pedacos_onix: pedacosOnix.length, regras_onix: regrasOnix.length, teto_ms: (rOnix && rOnix.teto_ms) || null, erro: (rOnix && rOnix.erro) || null },
      };
    }],
    ['conversas', [], () => (memoria.buscarConversas ? memoria.buscarConversas(mensagem, { nivel }) : [])],
  ];

  let resultados;
  if (String((env && env.PREPARO_PARALELO) || '').trim().toLowerCase() === 'nao') {
    // Fila antiga, so com a medicao nova por etapa.
    resultados = [];
    for (const [nome, padrao, fn] of etapas) {
      resultados.push(await medirEtapa(nome, tempos, falhas, padrao, fn));
    }
  } else {
    resultados = await Promise.all(etapas.map(([nome, padrao, fn]) => medirEtapa(nome, tempos, falhas, padrao, fn)));
  }

  const [regrasCasa, memorias, pedacosCasa, conjunta, conversas] = resultados;
  return {
    // Mesma ordem de antes: regras da Casa primeiro, Onix depois.
    regras: (regrasCasa || []).concat(conjunta.regrasOnix || []),
    memorias: memorias || [],
    pedacosCasa: pedacosCasa || [],
    pedacosOnix: conjunta.pedacosOnix || [],
    buscaConjunta: conjunta.buscaConjunta,
    conversas: conversas || [],
    tempos,
    falhas,
  };
}

module.exports = { prepararBuscas, medirEtapa };
