'use strict';
// Porta de download para o painel do Diamante Bot:
// GET /download?url=LINK&apikey=MASTER_KEY -> { url: link direto do arquivo }
// A IA não entra aqui: é tradução direta do link para a API de download certa.
const express = require('express');
const cfg = require('../lib/config');
const { safeEqual } = require('../lib/crypto');
const { baixarYoutube, baixarYoutubeArquivo, baixarVideoApify } = require('../lib/baixar');

const router = express.Router();

async function buscarJson(url, opcoes = {}) {
  const r = await fetch(url, { ...opcoes, signal: AbortSignal.timeout(60000) }); // NOVO (21/12/2026): download de link espera 60s
  const texto = await r.text();
  try { return JSON.parse(texto); } catch { return null; }
}

async function viaTikwm(link) {
  const corpo = new URLSearchParams({ url: link, hd: '1' });
  const d = await buscarJson('https://www.tikwm.com/api/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: corpo.toString(),
  });
  return d?.data?.hdplay || d?.data?.play || d?.data?.music || '';
}

async function viaFxTwitter(link) {
  const m = /(?:twitter\.com|x\.com)\/([^/]+)\/status\/(\d+)/i.exec(link);
  if (!m) return '';
  const d = await buscarJson(`https://api.fxtwitter.com/${m[1]}/status/${m[2]}`);
  const videos = d?.tweet?.media?.videos || [];
  const melhor = videos.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  return melhor?.url || d?.tweet?.media?.photos?.[0]?.url || '';
}

async function viaFreeApi(link) {
  const d = await buscarJson(`https://freeapi.pro/api/alldl?url=${encodeURIComponent(link)}`);
  return d?.mediaInfo?.videoUrl || d?.mediaInfo?.audioUrl || d?.url || d?.download || '';
}

router.get('/', async (req, res) => {
  const chave = String(req.query.apikey || req.headers['x-master-key'] || '').trim();
  if (!chave || !safeEqual(chave, cfg.MASTER_KEY)) {
    return res.status(401).json({ erro: 'Chave inválida.' });
  }
  const link = String(req.query.url || '').trim();
  if (!/^https?:\/\//i.test(link)) {
    return res.status(400).json({ erro: 'Informe o link em ?url=' });
  }
  try {
    let direto = '';
    // NOVO (20/12/2026): YouTube baixa o arquivo de verdade e devolve o link da
    // própria Chave Mestra (o link do Google recusava o bot com 403).
    if (/(youtube\.com|youtu\.be)/i.test(link)) {
      const arquivo = await baixarYoutubeArquivo(link).catch(() => null);
      if (arquivo) direto = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp4';
    }
    if (!direto && /(youtube\.com|youtu\.be)/i.test(link)) direto = await baixarYoutube(link).catch(() => '');
    // NOVO (28/12/2026, aprovado pelo dono): cookies recusaram o
    // video, reserva Apify tenta antes de desistir (teto por
    // execucao/mes e proxy residencial desligado em lib/baixar.js).
    if (!direto && /(youtube\.com|youtu\.be)/i.test(link) && baixarVideoApify) {
      const arquivo = await baixarVideoApify(link, 150000, '360').catch(() => null);
      if (arquivo) direto = 'https://chave-mestre.onrender.com/midia-arquivo/' + arquivo.id + '.mp4';
    }
    if (!direto && /tiktok\.com/i.test(link)) direto = await viaTikwm(link).catch(() => '');
    if (!direto && /(twitter\.com|x\.com)/i.test(link)) direto = await viaFxTwitter(link).catch(() => '');
    if (!direto) direto = await viaFreeApi(link).catch(() => '');
    if (!direto) {
      return res.status(502).json({ erro: 'Nenhuma API de download conseguiu esse link agora.' });
    }
    return res.json({ url: direto });
  } catch (e) {
    return res.status(502).json({ erro: 'Falha no download: ' + e.message });
  }
});

module.exports = router;
