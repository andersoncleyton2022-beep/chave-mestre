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
