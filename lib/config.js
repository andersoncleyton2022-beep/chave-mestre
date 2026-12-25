'use strict';
// Lê todas as variáveis de ambiente num lugar só.
const path = require('path');
const e = process.env;
const num = (v, d) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

module.exports = {
  PORT: num(e.PORT, 3000),
  MASTER_KEY: e.MASTER_KEY || '',
  CLIENT_KEYS: list(e.CLIENT_KEYS),
  // NOVO (25/12/2026, painel de projetos): nome de cada chave-filha, na
  // mesma ordem de CLIENT_KEYS (ex.: "acervo,manga,bot"). Sem esta
  // variável valem os nomes padrão pela posição — ver lib/projetos.js.
  CLIENT_KEY_NAMES: list(e.CLIENT_KEY_NAMES),
  ENCRYPTION_KEY: e.ENCRYPTION_KEY || e.MASTER_KEY || '',
  CORS_ORIGINS: list(e.CORS_ORIGINS || '*'),
  BODY_LIMIT: e.BODY_LIMIT || '256kb',
  CHAT_BODY_LIMIT: e.CHAT_BODY_LIMIT || '12mb', // foto/áudio anexado em base64 na porta /v1
  ADMIN_BODY_LIMIT: e.ADMIN_BODY_LIMIT || '10mb',
  TIMEOUT_MS: num(e.TIMEOUT_MS, 25000),
  DETECT_TIMEOUT_MS: num(e.DETECT_TIMEOUT_MS, 8000),
  DETECT_BUDGET_MS: num(e.DETECT_BUDGET_MS, 30000),
  MAX_RESPONSE_BYTES: num(e.MAX_RESPONSE_BYTES, 5 * 1024 * 1024),
  RATE_LIMIT_MAX: num(e.RATE_LIMIT_MAX, 120),
  RATE_LIMIT_WINDOW_MS: num(e.RATE_LIMIT_WINDOW_MS, 60000),
  AUTH_FAIL_MAX: num(e.AUTH_FAIL_MAX, 10),
  AUTH_FAIL_WINDOW_MS: num(e.AUTH_FAIL_WINDOW_MS, 5 * 60000),
  MAX_ATTEMPTS: num(e.MAX_ATTEMPTS, 5),
  DEFAULT_AI_PROVIDER: (e.DEFAULT_AI_PROVIDER || '').trim().toLowerCase(),
  FALLBACK_AI_PROVIDER: list(e.FALLBACK_AI_PROVIDER).map((s) => s.toLowerCase()),
  DEFAULT_IMAGE_PROVIDER: (e.DEFAULT_IMAGE_PROVIDER || '').trim().toLowerCase(),
  MONGODB_URI: e.MONGODB_URI || '',
  MONGODB_DB: e.MONGODB_DB || 'chave_mestra',
  REGISTRY_JSON: e.REGISTRY_JSON || '',
  DATA_DIR: e.DATA_DIR || path.join(__dirname, '..', 'data'),
};
