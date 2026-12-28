'use strict';
// ROBÔ TESTADOR (NOVO 20/12/2026, aprovado pelo dono — melhoria 5, COM TRAVA):
// de tempos em tempos ele testa os itens cadastrados com a mesma chamada leve
// do painel (bolinha de status). Item comum que falhar em N rodadas seguidas
// (padrão 3, uma rodada a cada 6h) é DESATIVADO, para a IA do chat não
// escolher API quebrada. Se um item desativado PELO ROBÔ voltar a responder
// numa rodada seguinte, ele é REATIVADO sozinho. Item que o dono desativou
// na mão o robô nem testa — continua como o dono deixou.
//
// TRAVA DE SEGURANÇA (pedida pelo dono, provada no teste):
// - "download-youtube" é INTOCÁVEL: guarda os cookies do YouTube (não é uma
//   API comum; a bolinha dele fica vermelha à toa) e o download de
//   vídeo/música exige ele ativo. O robô NUNCA desliga nem mexe nele.
//   O teste dele é o download de verdade funcionar (yt-dlp resolve o link
//   direto de um vídeo conhecido, sem baixar o arquivo). Se falhar, o robô
//   só REGISTRA no histórico e no status — nunca desativa.
// - Também são protegidos (testa e registra, nunca desativa): os outros
//   itens do grupo "download", as IAs de texto e de imagem (elas já têm
//   rodízio/cooldown próprios), a reserva 1min.AI e o "whatsapp-meta"
//   (estacionado por decisão do dono). Ou seja: o robô só desativa API
//   comum (tipo api/url_publica) que morreu de verdade.
//
// O estado (falhas seguidas, quem o robô desativou, última rodada) fica
// numa coleção "robo" do mesmo MongoDB, para sobreviver a reinício do
// Render; sem Mongo, fica na memória. Gravar estado nunca quebra a rodada.
//
// Ajustes por variável de ambiente (opcional):
//   ROBO_INTERVALO_HORAS (padrão 6) | ROBO_FALHAS_PARA_DESLIGAR (padrão 3)
//   ROBO_DESLIGAR=1 desliga o robô periódico (a porta manual continua).
const cfg = require('./config');

const PROTEGIDOS_ALIAS = new Set(['download-youtube', 'whatsapp-meta']);
const VIDEO_TESTE_YOUTUBE = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const num = (v, d) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);
const INTERVALO_MS = Math.max(1, num(process.env.ROBO_INTERVALO_HORAS, 6)) * 60 * 60 * 1000;
const FALHAS_PARA_DESLIGAR = Math.max(1, num(process.env.ROBO_FALHAS_PARA_DESLIGAR, 3));
const PAUSA_MS = 150; // respiro entre um teste e outro, para não martelar
const PARALELO = 4; // testes ao mesmo tempo (hosts diferentes, na maioria)

// Dependências reais (preguiçosas, para não criar ciclo de require).
// O teste local troca por versões falsas via _teste.definirDeps.
let deps = null;
function obterDeps() {
  if (!deps) {
    deps = {
      store: require('./store'),
      testItem: require('./detect').testItem,
      baixarYoutube: require('./baixar').baixarYoutube,
      historico: require('./historico'),
      pausaMs: PAUSA_MS,
      persistir: null, // null = usa o Mongo de verdade (coleção "robo")
    };
  }
  return deps;
}

// Quem o robô NUNCA desativa. Ver a trava no cabeçalho deste arquivo.
function ehProtegido(item) {
  if (!item || !item.alias) return true;
  if (PROTEGIDOS_ALIAS.has(item.alias)) return true; // download-youtube, whatsapp-meta
  if (item.group === 'download') return true;
  if (item.type === 'ia_texto' || item.type === 'ia_imagem') return true;
  if (/^1min(-\d+)?$/i.test(item.alias) || /api\.1min\.ai/i.test(item.baseUrl || '')) return true; // reserva
  if (item.alias.startsWith('env-') || item.source === 'env') return true; // somente leitura
  return false;
}

// ---------- estado persistido (coleção "robo" no Mongo, ou memória) ----------
const estado = {
  falhas: {}, // alias -> falhas seguidas
  desativadosPeloRobo: [], // aliases que o robô desativou (só esses ele reativa)
  ultimaRodada: null, // resumo legível da última rodada
};
let estadoCarregado = false;
let colRobo = null;
let conectandoRobo = null;
let mongoRoboFalhouAte = 0;

async function obterColecaoRobo() {
  if (colRobo) return colRobo;
  if (!cfg.MONGODB_URI) return null;
  if (Date.now() < mongoRoboFalhouAte) return null;
  if (!conectandoRobo) {
    conectandoRobo = (async () => {
      const { MongoClient } = require('mongodb');
      const client = new MongoClient(cfg.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
      await client.connect();
      colRobo = client.db(cfg.MONGODB_DB).collection('robo');
      return colRobo;
    })().catch((err) => {
      mongoRoboFalhouAte = Date.now() + 60000;
      console.error('[robo] MongoDB indisponível, estado só na memória:', err.message);
      return null;
    }).finally(() => { conectandoRobo = null; });
  }
  return conectandoRobo;
}

async function carregarEstado() {
  if (estadoCarregado) return;
  estadoCarregado = true;
  try {
    const d = obterDeps();
    const salvo = d.persistir ? await d.persistir.carregar() : await (async () => {
      const c = await obterColecaoRobo();
      return c ? c.findOne({ _id: 'estado' }) : null;
    })();
    if (salvo) {
      estado.falhas = salvo.falhas && typeof salvo.falhas === 'object' ? salvo.falhas : {};
      estado.desativadosPeloRobo = Array.isArray(salvo.desativadosPeloRobo) ? salvo.desativadosPeloRobo : [];
      estado.ultimaRodada = salvo.ultimaRodada || null;
    }
  } catch (err) {
    console.error('[robo] não consegui carregar o estado:', err.message);
  }
}

async function salvarEstado() {
  try {
    const d = obterDeps();
    const doc = {
      falhas: estado.falhas,
      desativadosPeloRobo: estado.desativadosPeloRobo,
      ultimaRodada: estado.ultimaRodada,
    };
    if (d.persistir) { await d.persistir.salvar(doc); return; }
    const c = await obterColecaoRobo();
    if (c) await c.replaceOne({ _id: 'estado' }, { _id: 'estado', ...doc }, { upsert: true });
  } catch (err) {
    console.error('[robo] não consegui salvar o estado:', err.message);
  }
}

// ---------- teste de um item ----------
async function testarItem(item) {
  const d = obterDeps();
  // TRAVA: o download-youtube NÃO é testado como API comum (cookie não é
  // chave; chamar a base dele falha à toa e a bolinha fica vermelha sem
  // motivo). O teste dele é o download de verdade funcionar: o yt-dlp,
  // com os cookies guardados, resolve o link direto de um vídeo conhecido.
  if (item.alias === 'download-youtube') {
    const inicio = Date.now();
    try {
      const url = await d.baixarYoutube(VIDEO_TESTE_YOUTUBE);
      const ok = /^https?:\/\//.test(String(url || ''));
      return {
        ok,
        status: ok ? 200 : 0,
        ms: Date.now() - inicio,
        detalhe: ok
          ? 'Download do YouTube funcionando (yt-dlp resolveu o link com os cookies).'
          : 'Download do YouTube não resolveu o link (cookies podem ter expirado). Item protegido: NÃO foi desativado.',
      };
    } catch (e) {
      return { ok: false, status: 0, ms: Date.now() - inicio, detalhe: `Erro no teste de download: ${e.message}. Item protegido: NÃO foi desativado.` };
    }
  }
  return d.testItem(item);
}

function registrarHistorico(reg) {
  try { obterDeps().historico.registrar({ porta: '/admin/robo', tarefa: 'robo', ...reg }); } catch { /* histórico nunca quebra o robô */ }
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function mapLimit(arr, limit, fn) {
  const out = new Array(arr.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, arr.length) }, async () => {
    while (i < arr.length) { const idx = i++; out[idx] = await fn(arr[idx], idx); }
  }));
  return out;
}

// ---------- a rodada ----------
let rodando = false;
let proximaRodadaEm = null;

async function rodarRodada(origem) {
  if (rodando) return { ok: true, rodando: true, aviso: 'Já tem uma rodada do robô em andamento.' };
  rodando = true;
  const inicio = Date.now();
  try {
    await carregarEstado();
    const d = obterDeps();
    const desativadosSet = new Set(estado.desativadosPeloRobo);
    // Testa: tudo que está ativo + o que o PRÓPRIO robô desativou (para
    // reativar se voltou). Item desativado na mão pelo dono fica de fora.
    const alvos = d.store.all().filter((it) => it.enabled !== false || desativadosSet.has(it.alias));
    const resumo = {
      em: new Date().toISOString(),
      origem: origem || 'periodica',
      testados: 0,
      ok: 0,
      falharam: [],
      desativados: [],
      reativados: [],
      protegidosQueFalharam: [],
    };

    await mapLimit(alvos, PARALELO, async (item) => {
      if (d.pausaMs) await esperar(d.pausaMs);
      let r;
      try { r = await testarItem(item); } catch (e) { r = { ok: false, status: 0, ms: 0, detalhe: e.message }; }
      resumo.testados += 1;
      const protegido = ehProtegido(item);

      if (r.ok) {
        resumo.ok += 1;
        estado.falhas[item.alias] = 0;
        if (desativadosSet.has(item.alias)) {
          // Voltou a responder: reativa (só quem o robô tinha desativado).
          await d.store.upsert({ ...item, enabled: true, updatedAt: new Date().toISOString() });
          desativadosSet.delete(item.alias);
          resumo.reativados.push(item.alias);
          registrarHistorico({ ok: true, provider: item.alias, ms: r.ms, prompt: `robô reativou ${item.alias} (voltou a responder)` });
        }
        return;
      }

      // Falhou.
      estado.falhas[item.alias] = (estado.falhas[item.alias] || 0) + 1;
      const falhas = estado.falhas[item.alias];
      const registro = {
        alias: item.alias,
        status: r.status || 0,
        detalhe: String(r.detalhe || '').slice(0, 200),
        protegido,
        falhasSeguidas: falhas,
      };
      resumo.falharam.push(registro);

      if (protegido) {
        // TRAVA: protegido NUNCA é desativado, falhe quantas vezes falhar.
        // Só registra (status + histórico) para o dono ficar sabendo.
        resumo.protegidosQueFalharam.push(item.alias);
        registrarHistorico({
          ok: false,
          provider: item.alias,
          ms: r.ms,
          erro: registro.detalhe,
          prompt: `robô: protegido ${item.alias} falhou (${falhas}x seguidas) — NÃO desativado (trava)`,
        });
        return;
      }

      if (item.enabled !== false && falhas >= FALHAS_PARA_DESLIGAR) {
        await d.store.upsert({ ...item, enabled: false, updatedAt: new Date().toISOString() });
        desativadosSet.add(item.alias);
        resumo.desativados.push(item.alias);
        registrarHistorico({
          ok: false,
          provider: item.alias,
          ms: r.ms,
          erro: registro.detalhe,
          prompt: `robô desativou ${item.alias} (${falhas} rodadas falhando)`,
        });
      }
    });

    // Limpa contadores zerados e aliases que sumiram do registro.
    const aliasesVivos = new Set(d.store.all().map((i) => i.alias));
    for (const alias of Object.keys(estado.falhas)) {
      if (!estado.falhas[alias] || !aliasesVivos.has(alias)) delete estado.falhas[alias];
    }
    estado.desativadosPeloRobo = [...desativadosSet].filter((a) => aliasesVivos.has(a));
    resumo.duracaoMs = Date.now() - inicio;
    resumo.falharam.sort((a, b) => a.alias.localeCompare(b.alias));
    estado.ultimaRodada = resumo;
    await salvarEstado();
    registrarHistorico({
      ok: true,
      ms: resumo.duracaoMs,
      prompt: `robô terminou a rodada: ${resumo.testados} testados, ${resumo.ok} ok, ${resumo.falharam.length} falharam, ${resumo.desativados.length} desativados, ${resumo.reativados.length} reativados`,
    });
    console.log(`[robo] rodada (${resumo.origem}): ${resumo.testados} testados, ${resumo.ok} ok, ${resumo.falharam.length} falharam, desativados: ${resumo.desativados.join(', ') || 'nenhum'}, reativados: ${resumo.reativados.join(', ') || 'nenhum'}`);
    return { ok: true, rodando: false, ultimaRodada: resumo };
  } finally {
    rodando = false;
  }
}

async function status() {
  await carregarEstado();
  return {
    rodando,
    intervaloHoras: INTERVALO_MS / 3600000,
    falhasParaDesligar: FALHAS_PARA_DESLIGAR,
    proximaRodadaEm,
    protegidos: {
      regra: 'O robô NUNCA desativa: download-youtube (cookies do YouTube), grupo download, IAs de texto/imagem, reserva 1min.AI, whatsapp-meta e itens de ambiente. Só desativa API comum que falhar em rodadas seguidas.',
      aliases: [...PROTEGIDOS_ALIAS],
    },
    falhasSeguidas: estado.falhas,
    desativadosPeloRobo: estado.desativadosPeloRobo,
    ultimaRodada: estado.ultimaRodada,
  };
}

// Robô periódico: primeira rodada 30 min depois de ligar (não martela a
// cada deploy/reinício do Render), depois de 6 em 6 horas.
let timer = null;
function iniciar() {
  if (timer || process.env.ROBO_DESLIGAR === '1') return;
  const agendar = (ms) => {
    proximaRodadaEm = new Date(Date.now() + ms).toISOString();
    timer = setTimeout(async () => {
      try { await rodarRodada('periodica'); } catch (e) { console.error('[robo] rodada falhou:', e.message); }
      agendar(INTERVALO_MS);
    }, ms);
    if (timer.unref) timer.unref();
  };
  agendar(30 * 60 * 1000);
  console.log(`[robo] testador ligado: primeira rodada em 30 min, depois a cada ${INTERVALO_MS / 3600000}h (desativa API comum após ${FALHAS_PARA_DESLIGAR} rodadas falhando; protegidos nunca).`);
}

module.exports = {
  iniciar,
  rodarRodada,
  status,
  ehProtegido,
  // Só para o teste local provar a trava sem rede nem Mongo de verdade.
  _teste: {
    definirDeps: (novas) => { deps = { pausaMs: 0, persistir: null, ...novas }; },
    reiniciarEstado: () => {
      estado.falhas = {};
      estado.desativadosPeloRobo = [];
      estado.ultimaRodada = null;
      estadoCarregado = false;
      rodando = false;
    },
    estado,
  },
};

// NOVO (24/12/2026, aprovado pelo dono): download-youtube-2 e a reserva
// de cookies da segunda conta do YouTube, mesma trava do principal:
// protegido, nunca desativado, e NAO testado como API comum (cookie nao
// e chave; chamar a base dele falha a toa). O teste de verdade das duas
// contas e o download funcionar pelo rodizio em lib/baixar.js. So
// acrescentando: o conjunto de protegidos ganha o alias novo e o teste
// dele devolve protegido sem chamar a base. Nada acima foi tirado.
PROTEGIDOS_ALIAS.add('download-youtube-2');
const testarItemAnteriorRodizio = testarItem;
testarItem = async function testarItemComReserva(item) {
  if (item && item.alias === 'download-youtube-2') {
    return {
      ok: true,
      status: 200,
      ms: 0,
      detalhe: 'Reserva de cookies do YouTube (segunda conta): protegida, nao testada como API comum. Item protegido: NAO foi desativado.',
    };
  }
  return testarItemAnteriorRodizio(item);
};

// NOVO (28/12/2026, aprovado pelo dono): contas Apify (apify,
// apify-2...) sao a reserva de video, mesma trava dos cookies:
// protegidas, nunca desativadas e NAO testadas como API comum
// (chamar a base nao prova nada e a bolinha vermelha engana). O
// teste de verdade e a reserva entregar video recusado, com teto
// por execucao e por mes em lib/baixar.js. So acrescentando.
const testarItemAnteriorApify = testarItem;
testarItem = async function testarItemComApify(item) {
  if (item && /^apify(-\d+)?$/.test(item.alias)) {
    return {
      ok: true,
      status: 200,
      ms: 0,
      detalhe: 'Reserva Apify de video: protegida, nao testada como API comum. Item protegido: NAO foi desativado.',
    };
  }
  return testarItemAnteriorApify(item);
};
