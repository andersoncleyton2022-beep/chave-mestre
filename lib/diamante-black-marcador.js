'use strict';
// NOVO (30/12/2026, pedido do dono): marcador de espaco do MongoDB
// na aba Diamante Black, ideia aproveitada do marcador da casa do
// Onix (recado dele, sem executar codigo de fora). So numeros, sem
// titulo de documento. Usado = dados + indices (dbStats do banco
// inteiro da Casa, que e o armario que enche). Limite padrao do
// MongoDB gratis: 512 MB (MONGODB_LIMITE_MB muda se um dia crescer).
const MB = 1024 * 1024;

function limiteBytes() {
  const mb = Number(process.env.MONGODB_LIMITE_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : 512) * MB;
}

function formatarMB(bytes) {
  const mb = Math.max(0, Number(bytes) || 0) / MB;
  return mb.toFixed(mb < 10 ? 1 : 0).replace('.', ',') + ' MB';
}

// stats: retorno do dbStats (dataSize, indexSize, storageSize).
// contagens: { documentos, pedacos, memorias, regras, conversas }.
function montarMarcador(stats, contagens) {
  const dados = Math.max(0, Number(stats && stats.dataSize) || 0);
  const indices = Math.max(0, Number(stats && stats.indexSize) || 0);
  const usado = dados + indices;
  const limite = limiteBytes();
  const livre = Math.max(0, limite - usado);
  const percentual = limite > 0 ? Math.min(100, (usado / limite) * 100) : 0;
  const cor = percentual >= 90 ? 'vermelho' : percentual >= 70 ? 'amarelo' : 'verde';
  const c = contagens || {};
  return {
    ok: true,
    usado_bytes: usado,
    dados_bytes: dados,
    indices_bytes: indices,
    limite_bytes: limite,
    livre_bytes: livre,
    usado: formatarMB(usado),
    limite: formatarMB(limite),
    livre: formatarMB(livre),
    percentual: Math.round(percentual * 10) / 10,
    cor,
    documentos: Number(c.documentos) || 0,
    pedacos: Number(c.pedacos) || 0,
    memorias: Number(c.memorias) || 0,
    regras: Number(c.regras) || 0,
    conversas: Number(c.conversas) || 0,
  };
}

module.exports = { montarMarcador, formatarMB, limiteBytes };
