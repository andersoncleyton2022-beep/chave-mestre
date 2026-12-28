'use strict';
// PAINEL DE LOGS AO VIVO (NOVO 28/12/2026, aprovado pelo dono): caderno
// limpo de erros e avisos da Casa, com hora/minuto/segundo de cada um,
// para o dono acompanhar sem abrir os Logs do Render. Guarda 24 horas
// (pedido: 6 horas ou mais se der) na memória, com teto de linhas para
// não pesar nos 512 MB. Erro de chamada de IA também vem do histórico
// no MongoDB (7 dias), então o painel sobrevive a reinício do Render;
// este caderno guarda o resto: console.error/warn e portas que
// responderam erro. NUNCA guarda chave/token: texto longo sem espaço,
// Bearer e data URI são cortados antes de guardar.

const RETENCAO_MS = 24 * 60 * 60 * 1000; // 24 horas
const MAX_LINHAS = 1500;
const linhas = []; // da mais nova para a mais velha
const desde = new Date().toISOString();
let consoleInstalado = false;
let gravandoConsole = false;

function limpar(texto, max) {
  const limpo = String(texto || '')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [omitido]')
    .replace(/data:(image|audio|video)\/[^"\s]{20,}/g, 'data:$1/[mídia anexada]')
    .replace(/[A-Za-z0-9+/=_-]{40,}/g, '[trecho longo omitido]')
    .replace(/\s+/g, ' ')
    .trim();
  return limpo ? limpo.slice(0, max || 300) : '';
}

function podar(agora) {
  const limite = (agora || Date.now()) - RETENCAO_MS;
  while (linhas.length && new Date(linhas[linhas.length - 1].em).getTime() < limite) linhas.pop();
  while (linhas.length > MAX_LINHAS) linhas.pop();
}

// Registra uma linha. Nunca lança erro: log que quebra a Casa é pior
// que log faltando.
function registrar(nivel, origem, mensagem) {
  try {
    const msg = limpar(mensagem, 300);
    if (!msg) return;
    linhas.unshift({
      em: new Date().toISOString(),
      nivel: nivel === 'erro' ? 'erro' : 'aviso',
      origem: limpar(origem, 60) || 'casa',
      mensagem: msg,
    });
    podar();
  } catch (_) { /* nunca quebra quem chamou */ }
}

// Escuta console.error/console.warn da Casa inteira (yt-dlp, robô,
// histórico, downloads...) sem mudar o que já vai pros Logs do Render:
// o original continua sendo chamado, só ganhamos uma cópia limpa aqui.
function instalarConsole() {
  if (consoleInstalado) return;
  consoleInstalado = true;
  for (const [metodo, nivel] of [['error', 'erro'], ['warn', 'aviso']]) {
    const original = console[metodo].bind(console);
    console[metodo] = (...args) => {
      original(...args);
      if (gravandoConsole) return;
      gravandoConsole = true;
      try {
        const texto = args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ');
        // Aviso de boot repetido e linha do /diag não entram: o painel
        // é de erro/queda, não de conversa normal da Casa.
        if (!/^\[v1\]/.test(texto)) registrar(nivel, 'casa', texto);
      } catch (_) { /* idem */ } finally { gravandoConsole = false; }
    };
  }
}

// Linhas das últimas N horas (teto 24), da mais nova para a mais velha.
function listar(horas, limite) {
  const h = Math.min(24, Math.max(1, Number(horas) || 24));
  const n = Math.min(500, Math.max(1, parseInt(limite, 10) || 300));
  podar();
  const limiteMs = Date.now() - h * 60 * 60 * 1000;
  return linhas.filter((l) => new Date(l.em).getTime() >= limiteMs).slice(0, n);
}

module.exports = { registrar, listar, instalarConsole, limpar, desde, retencaoHoras: 24 };
