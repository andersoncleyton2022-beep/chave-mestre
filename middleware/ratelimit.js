'use strict';
// Limite básico de pedidos por IP (+ identificador da chave usada).
const crypto = require('crypto');
const cfg = require('../lib/config');
const { ApiError } = require('../lib/errors');

module.exports = function rateLimit() {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, h] of hits) if (now > h.reset) hits.delete(k);
  }, 30000).unref();

  return (req, res, next) => {
    const now = Date.now();
    const k = String(req.headers['x-master-key'] || req.headers.authorization || '');
    const id = k ? crypto.createHash('sha1').update(k).digest('hex').slice(0, 8) : '-';
    const bucket = `${req.ip}|${id}`;
    if (hits.size > 20000) hits.clear(); // proteção de memória
    let h = hits.get(bucket);
    if (!h || now > h.reset) { h = { n: 0, reset: now + cfg.RATE_LIMIT_WINDOW_MS }; hits.set(bucket, h); }
    h.n++;
    res.setHeader('X-RateLimit-Limit', cfg.RATE_LIMIT_MAX);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, cfg.RATE_LIMIT_MAX - h.n));
    if (h.n > cfg.RATE_LIMIT_MAX) {
      res.setHeader('Retry-After', Math.ceil((h.reset - now) / 1000));
      throw new ApiError(429, 'Muitos pedidos. Tente de novo em instantes.', 'limite_de_pedidos');
    }
    next();
  };
};
