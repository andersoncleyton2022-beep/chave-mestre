'use strict';
// Proteção SSRF: impede que o hub seja usado para acessar a rede interna.
const dns = require('dns').promises;
const net = require('net');
const { ApiError } = require('./errors');

function ipv4Private(ip) {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return ipv4Private(ip);
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;
    const m = l.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (m) return ipv4Private(m[1]);
    const h = l.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (h) {
      const x = parseInt(h[1], 16), y = parseInt(h[2], 16);
      return ipv4Private(`${x >> 8}.${x & 255}.${y >> 8}.${y & 255}`);
    }
    return /^f[cd]/.test(l) || /^fe[89ab]/.test(l);
  }
  return true;
}

const blocked = () => new ApiError(400, 'Endereço bloqueado por segurança (rede interna/local não é permitida).', 'url_bloqueada');

async function defaultValidator(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new ApiError(400, 'URL inválida.', 'url_invalida'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ApiError(400, 'Só são permitidas URLs http e https.', 'url_invalida');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || /\.(localhost|local|internal|lan|home|corp)$/.test(host)) throw blocked();
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw blocked();
    return u;
  }
  let addrs;
  try { addrs = await dns.lookup(host, { all: true }); }
  catch { throw new ApiError(502, `Não consegui encontrar o endereço "${host}" (DNS).`, 'dns'); }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw blocked();
  return u;
}

let validator = defaultValidator;
module.exports = {
  assertSafeUrl: (raw) => validator(raw),
  setValidator: (fn) => { validator = fn || defaultValidator; }, // só para testes
  isPrivateIp,
};
