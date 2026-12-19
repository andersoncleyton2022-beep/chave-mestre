'use strict';
// Autenticação pela Chave Mestra (header x-master-key ou Authorization: Bearer).
const cfg = require('../lib/config');
const { safeEqual } = require('../lib/crypto');
const { ApiError } = require('../lib/errors');

const fails = new Map(); // ip -> { n, reset }
setInterval(() => {
  const now = Date.now();
  for (const [ip, f] of fails) if (now > f.reset) fails.delete(ip);
}, 60000).unref();

function getKey(req) {
  const x = req.headers['x-master-key'];
  if (x) return String(x).trim();
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

function makeCheck(allowClientKeys) {
  return (req, res, next) => {
    const now = Date.now();
    let f = fails.get(req.ip);
    if (f && now > f.reset) { fails.delete(req.ip); f = null; }
    if (f && f.n >= cfg.AUTH_FAIL_MAX) throw new ApiError(429, 'Muitas tentativas com chave errada. Espere alguns minutos.', 'muitas_tentativas');

    const key = getKey(req);
    let ok = false;
    if (key) {
      ok = safeEqual(key, cfg.MASTER_KEY);
      if (!ok && allowClientKeys) ok = cfg.CLIENT_KEYS.map((c) => safeEqual(key, c)).some(Boolean);
    }
    if (!ok) {
      if (!f) { f = { n: 0, reset: now + cfg.AUTH_FAIL_WINDOW_MS }; fails.set(req.ip, f); }
      f.n++;
      throw new ApiError(401, 'Chave Mestra ausente ou inválida. Envie no header x-master-key ou em Authorization: Bearer <chave>.', 'nao_autorizado');
    }
    next();
  };
}

module.exports = {
  requireApi: makeCheck(true), // /v1: Chave Mestra ou chave-filha
  requireMaster: makeCheck(false), // /admin: só a Chave Mestra
};
