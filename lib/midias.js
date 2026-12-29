'use strict';
// Guarda temporária de mídia gerada (base64) para servir por link curto.
// Expira em 1 hora; é só ponte para o WhatsApp baixar a imagem.
const crypto = require('crypto');
const itens = new Map();

function guardar(buffer, mime) {
  const id = crypto.randomBytes(12).toString('hex');
  itens.set(id, { buffer, mime: mime || 'image/png', ate: Date.now() + 60 * 60 * 1000 });
  if (itens.size > 100) {
    for (const [k, v] of itens) if (v.ate < Date.now()) itens.delete(k);
  }
  return id;
}

function pegar(id) {
  const v = itens.get(id);
  if (!v || v.ate < Date.now()) return null;
  return v;
}

module.exports = { guardar, pegar };

// ALIVIO DE MEMORIA (NOVO 29/12/2026, aprovado pelo dono): a midia
// gerada guardada por 1 hora nao tinha teto de tamanho total. A
// versao abaixo e a mesma guardar() de cima, so com teto de bytes
// do total (32 MB): expirada sai primeiro, depois a mais velha,
// ate caber a nova. A original continua inteira acima.
const MAX_BYTES_MIDIAS_TOTAL = 32 * 1024 * 1024;

function bytesDasMidias() {
  let total = 0;
  for (const v of itens.values()) total += v.buffer ? v.buffer.length : 0;
  return total;
}

function guardarV2(buffer, mime) {
  const agora = Date.now();
  for (const [k, v] of itens) if (v.ate < agora) itens.delete(k);
  const tamanho = buffer ? buffer.length : 0;
  while (itens.size && bytesDasMidias() + tamanho > MAX_BYTES_MIDIAS_TOTAL) {
    itens.delete(itens.keys().next().value);
  }
  const id = crypto.randomBytes(12).toString('hex');
  itens.set(id, { buffer, mime: mime || 'image/png', ate: agora + 60 * 60 * 1000 });
  return id;
}

function resumoMidias() {
  const agora = Date.now();
  for (const [k, v] of itens) if (v.ate < agora) itens.delete(k);
  return { itens: itens.size, bytes: bytesDasMidias(), maxBytes: MAX_BYTES_MIDIAS_TOTAL };
}

module.exports.guardar = guardarV2;
module.exports.resumoMidias = resumoMidias;
