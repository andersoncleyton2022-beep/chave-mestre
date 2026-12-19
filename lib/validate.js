'use strict';
// Validações simples dos campos que chegam nos pedidos.
const { ApiError } = require('./errors');
const bad = (msg) => new ApiError(400, msg, 'campo_invalido');

function reqString(v, nome, max = 200000) {
  if (typeof v !== 'string' || !v.trim()) throw bad(`O campo "${nome}" é obrigatório (texto).`);
  if (v.length > max) throw bad(`O campo "${nome}" é grande demais.`);
  return v;
}
function optString(v, nome, max = 200000) {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw bad(`O campo "${nome}" precisa ser texto.`);
  if (v.length > max) throw bad(`O campo "${nome}" é grande demais.`);
  return v;
}
function optNumber(v, min, max, nome) {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`O campo "${nome}" precisa ser um número entre ${min} e ${max}.`);
  return n;
}
function optInt(v, min, max, nome) {
  const n = optNumber(v, min, max, nome);
  if (n === undefined) return undefined;
  if (!Number.isInteger(n)) throw bad(`O campo "${nome}" precisa ser um número inteiro.`);
  return n;
}
module.exports = { reqString, optString, optNumber, optInt };
