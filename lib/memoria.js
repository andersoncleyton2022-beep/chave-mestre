'use strict';
// ALIVIO DE MEMORIA (NOVO 29/12/2026, aprovado pelo dono): a Casa
// passou dos 512 MB do Render gratis as 06:54 e reiniciou sozinha.
// Este arquivo e a vigia nova: mede a memoria de verdade do processo
// (RSS = mesa inteira, incluindo filhos? nao: RSS e so este processo;
// yt-dlp/ffmpeg filhos contam nos mesmos 512 MB do servico, por isso
// o trabalho pesado tambem ganhou fila de um por vez em lib/baixar.js),
// guarda o pico com hora pra proxima vez ter prova, avisa no painel
// de logs quando apertar e oferece a fila curta de trabalho pesado.
// Nada aqui apaga nem substitui o que existia.

const LIMITE_MB = 512;
const AVISO_MB = 400;
const amostras = []; // { em, rssMb, heapMb, externoMb }
const MAX_AMOSTRAS = 5760; // 24h medindo a cada 15s
let pico = null;
let vigiaLigada = false;
let ultimoAvisoEm = 0;

function mb(bytes) {
  return Math.round((Number(bytes) || 0) / (1024 * 1024) * 10) / 10;
}

function medir() {
  const uso = process.memoryUsage();
  const amostra = {
    em: new Date().toISOString(),
    rssMb: mb(uso.rss),
    heapMb: mb(uso.heapUsed),
    heapTotalMb: mb(uso.heapTotal),
    externoMb: mb(uso.external),
    buffersMb: mb(uso.arrayBuffers || 0),
  };
  amostras.push(amostra);
  while (amostras.length > MAX_AMOSTRAS) amostras.shift();
  if (!pico || amostra.rssMb > pico.rssMb) pico = { ...amostra };
  if (amostra.rssMb >= AVISO_MB && Date.now() - ultimoAvisoEm > 5 * 60 * 1000) {
    ultimoAvisoEm = Date.now();
    console.warn('[memoria] RSS em ' + amostra.rssMb + ' MB de ' + LIMITE_MB
      + ' MB (heap ' + amostra.heapMb + ' MB, buffers ' + amostra.buffersMb
      + ' MB, pesado rodando: ' + (pesadoRodando || 'nenhum')
      + ', na fila: ' + filaPesada.length + ')');
  }
  return amostra;
}

function iniciarVigiaMemoria() {
  if (vigiaLigada) return;
  vigiaLigada = true;
  medir();
  const timer = setInterval(() => { try { medir(); } catch (_) { /* vigia nunca quebra a Casa */ } }, 15000);
  if (timer.unref) timer.unref();
}

// ---- fila curta de trabalho pesado: um por vez ----
// Download com yt-dlp/ffmpeg e reserva que baixa arquivo disputam os
// mesmos 512 MB. Dois juntos foi o aperto provavel das 06:54. Agora
// um roda, os proximos esperam na fila curta; quem esperar demais
// recebe { ocupado: true } e o chamador falha honesto, sem travar.
let pesadoRodando = '';
let pesadoDesde = 0;
const filaPesada = []; // { nome, resolve }
const MAX_FILA_PESADA = 3;
let pesadosConcluidos = 0;
let pesadosRecusados = 0;

function liberarPesado() {
  pesadoRodando = '';
  pesadoDesde = 0;
  const proximo = filaPesada.shift();
  if (proximo) proximo.resolve(true);
}

async function executarPesadoUmPorVez(nome, trabalho, esperaMs) {
  const espera = Math.max(0, Number(esperaMs) || 0);
  if (pesadoRodando) {
    if (filaPesada.length >= MAX_FILA_PESADA || !espera) {
      pesadosRecusados++;
      console.warn('[memoria] trabalho pesado recusado (ocupado com ' + pesadoRodando + '): ' + nome);
      return { ocupado: true, rodando: pesadoRodando };
    }
    const entrou = await new Promise((resolve) => {
      const item = { nome, resolve };
      filaPesada.push(item);
      setTimeout(() => {
        const i = filaPesada.indexOf(item);
        if (i >= 0) { filaPesada.splice(i, 1); resolve(false); }
      }, espera).unref?.();
    });
    if (!entrou) {
      pesadosRecusados++;
      console.warn('[memoria] trabalho pesado desistiu esperando ' + espera + 'ms: ' + nome);
      return { ocupado: true, rodando: pesadoRodando };
    }
  }
  pesadoRodando = String(nome || 'pesado');
  pesadoDesde = Date.now();
  medir();
  try {
    return await trabalho();
  } finally {
    pesadosConcluidos++;
    medir();
    liberarPesado();
  }
}

function resumoMemoria(extra) {
  const atual = medir();
  return {
    versao: 'alivio-memoria-2026-12-29',
    limiteMb: LIMITE_MB,
    avisoMb: AVISO_MB,
    atual,
    picoDesdeQueLigou: pico,
    usoPercentual: Math.round(atual.rssMb / LIMITE_MB * 1000) / 10,
    pesado: {
      rodando: pesadoRodando || null,
      rodandoHaSegundos: pesadoDesde ? Math.round((Date.now() - pesadoDesde) / 1000) : 0,
      naFila: filaPesada.map((f) => f.nome),
      concluidos: pesadosConcluidos,
      recusadosPorOcupado: pesadosRecusados,
    },
    amostrasGuardadas: amostras.length,
    ...(extra || {}),
  };
}

module.exports = { iniciarVigiaMemoria, executarPesadoUmPorVez, resumoMemoria, medir };
