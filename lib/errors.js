'use strict';
// Erro "esperado": vira uma resposta JSON clara em português.
class ApiError extends Error {
  constructor(status, mensagem, codigo, detalhes) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo || 'erro';
    this.detalhes = detalhes;
  }
}
module.exports = { ApiError };
