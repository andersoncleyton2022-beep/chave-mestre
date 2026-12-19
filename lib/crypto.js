'use strict';
// Criptografia das chaves guardadas (AES-256-GCM) e comparação segura.
const crypto = require('crypto');
const cfg = require('./config');

let keyBuf = null;
function getKey() {
  if (!cfg.ENCRYPTION_KEY) return null;
  if (!keyBuf) keyBuf = crypto.scryptSync(cfg.ENCRYPTION_KEY, 'chave-mestra-v1', 32);
  return keyBuf;
}

function encrypt(text) {
  const k = getKey();
  if (!k || !text) return text;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return 'enc:v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

function decrypt(text) {
  if (typeof text !== 'string' || !text.startsWith('enc:v1:')) return text;
  const k = getKey();
  if (!k) throw new Error('sem senha de criptografia');
  const raw = Buffer.from(text.slice(7), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', k, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

const sha = (s) => crypto.createHash('sha256').update(s).digest();
// Compara duas chaves sem vazar informação pelo tempo de resposta.
function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha(String(a)), sha(String(b)));
}
function fingerprint(...parts) {
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex');
}

module.exports = { encrypt, decrypt, safeEqual, fingerprint };
