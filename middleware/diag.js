'use strict';
// Diagnóstico: guarda as últimas chamadas que chegaram em /v1 — as aceitas E as recusadas —
// para descobrir se um bot realmente está chamando a Chave Mestra e o que acontece com ele.
// Nunca guarda a chave inteira, corpo ou IP: só caminho, status, tempo e uma "dica" da chave.
const MAX = 30;
const lista = [];
const desde = new Date().toISOString();
let total = 0;

function middleware(req, res, next) {
  const ini = Date.now();
  const caminhoOriginal = req.originalUrl.split('?')[0].slice(0, 120);
  res.on('finish', () => {
    total++;
    const c = req.chaveInfo;
    const reg = {
      em: new Date().toISOString(),
      metodo: req.method,
      caminho: caminhoOriginal,
      status: res.statusCode,
      ms: Date.now() - ini,
      agente: String(req.headers['user-agent'] || '').slice(0, 60) || undefined,
      chave: c ? `veio por "${c.origem}"${c.tamanho ? `, ${c.tamanho} caracteres, começa com "${c.comeca}"` : ''}` : undefined,
      motivo: req.motivoRecusa || undefined,
      stream: req.body && req.body.stream === true ? true : undefined,
      modo: req.modoChat || undefined, // agente (usa as APIs) ou puro (só a IA)
    };
    lista.unshift(reg);
    if (lista.length > MAX) lista.pop();
    // aparece nos Logs do Render
    console.log(`[v1] ${reg.metodo} ${reg.caminho} -> ${reg.status} (${reg.ms}ms)${reg.motivo ? ' | ' + reg.motivo : ''}${reg.chave ? ' | ' + reg.chave : ''}`);
  });
  next();
}

const resumo = (n = MAX) => ({ desde, totalDesdeQueLigou: total, chamadas: lista.slice(0, n) });
module.exports = { middleware, resumo };
