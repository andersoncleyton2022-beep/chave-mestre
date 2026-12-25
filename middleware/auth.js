'use strict';
// Autenticação pela Chave Mestra (header x-master-key ou Authorization: Bearer).
const cfg = require('../lib/config');
const { safeEqual } = require('../lib/crypto');
const { ApiError } = require('../lib/errors');
// NOVO (25/12/2026, painel de projetos): traduz a posição da chave-filha
// em nome do projeto (acervo, manga...), sem guardar a chave. Ver
// lib/projetos.js — as chaves atuais continuam valendo, nada muda nelas.
const projetos = require('../lib/projetos');

const fails = new Map(); // ip -> { n, reset }
setInterval(() => {
  const now = Date.now();
  for (const [ip, f] of fails) if (now > f.reset) fails.delete(ip);
}, 60000).unref();

// Onde a chave pode vir (aceita os jeitos que painéis de bot costumam usar).
// Devolve { chave, origem } — origem só serve para o diagnóstico.
function lerChave(req) {
  const h = req.headers;
  if (h['x-master-key']) return { chave: String(h['x-master-key']).trim(), origem: 'x-master-key' };
  const auth = String(h.authorization || '').trim();
  if (auth) {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    // aceita também "Authorization: <chave>" sem a palavra Bearer
    return { chave: (m ? m[1] : auth).trim(), origem: m ? 'Authorization: Bearer' : 'Authorization (sem Bearer)' };
  }
  for (const nome of ['x-api-key', 'api-key', 'apikey', 'x-auth-token']) {
    if (h[nome]) return { chave: String(h[nome]).trim(), origem: nome };
  }
  return { chave: '', origem: 'nenhuma' };
}
const getKey = (req) => lerChave(req).chave;

function makeCheck(allowClientKeys) {
  return (req, res, next) => {
    const now = Date.now();
    let f = fails.get(req.ip);
    if (f && now > f.reset) { fails.delete(req.ip); f = null; }
    if (f && f.n >= cfg.AUTH_FAIL_MAX) { req.motivoRecusa = 'IP bloqueado por muitas chaves erradas'; throw new ApiError(429, 'Muitas tentativas com chave errada. Espere alguns minutos.', 'muitas_tentativas'); }

    const { chave: key, origem } = lerChave(req);
    req.chaveInfo = { origem, tamanho: key.length, comeca: key.slice(0, 3) }; // nunca guarda a chave inteira
    let ok = false;
    if (key) {
      ok = safeEqual(key, cfg.MASTER_KEY);
      // NOVO (25/12/2026, painel de projetos): quem chamou, só pelo nome.
      // MASTER_KEY = 'dono' (painel/testes e, por enquanto, o Diamante
      // Bot); chave-filha = nome do projeto pela posição em CLIENT_KEYS.
      if (ok) req.projeto = 'dono';
      if (!ok && allowClientKeys) {
        const posicao = cfg.CLIENT_KEYS.findIndex((c) => safeEqual(key, c));
        ok = posicao >= 0;
        if (ok) req.projeto = projetos.projetoDaPosicao(posicao);
      }
    }
    if (!ok) {
      if (!f) { f = { n: 0, reset: now + cfg.AUTH_FAIL_WINDOW_MS }; fails.set(req.ip, f); }
      f.n++;
      req.motivoRecusa = !key ? 'sem chave no pedido' : 'chave não confere com a Chave Mestra';
      throw new ApiError(401, 'Chave Mestra ausente ou inválida. Envie no header x-master-key ou em Authorization: Bearer <chave>.', 'nao_autorizado');
    }
    next();
  };
}

module.exports = {
  requireApi: makeCheck(true), // /v1: Chave Mestra ou chave-filha
  requireMaster: makeCheck(false), // /admin: só a Chave Mestra
};
