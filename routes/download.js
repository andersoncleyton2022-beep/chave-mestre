'use strict';
// Porta de download para o painel do Diamante Bot:
// GET /download?url=LINK&apikey=MASTER_KEY -> { url: link direto do arquivo }
// A IA não entra aqui: é tradução direta do link para a API de download certa.
const express = require('express');
const cfg = require('../lib/config');
const { safeEqual } = require('../lib/crypto');
const store = require('../lib/store');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const router = express.Router();

async function buscarJson(url, opcoes = {}) {
  const r = await fetch(url, { ...opcoes, signal: AbortSignal.timeout(40000) });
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

let ytDlpPronto = null;
async function garantirYtDlp() {
  if (!ytDlpPronto) {
    ytDlpPronto = (async () => {
      const destino = path.join(os.tmpdir(), 'yt-dlp');
      if (!fs.existsSync(destino)) {
        const r = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux', { signal: AbortSignal.timeout(120000) });
        if (!r.ok) throw new Error('não baixei o yt-dlp');
        fs.writeFileSync(destino, Buffer.from(await r.arrayBuffer()), { mode: 0o755 });
      }
      return destino;
    })();
  }
  return ytDlpPronto;
}

async function viaYtDlp(link) {
  const itens = store.all();
  const item = itens.find((i) => i.alias === 'download-youtube' && i.enabled !== false);
  if (!item || !item.apiKey) return '';
  const cookies = path.join(os.tmpdir(), 'yt-cookies.txt');
  fs.writeFileSync(cookies, item.apiKey);
  const bin = await garantirYtDlp();
  return new Promise((resolve) => {
    execFile(bin, ['--cookies', cookies, '--js-runtimes', 'node', '--remote-components', 'ejs:github', '-g', '-f', 'best[ext=mp4]/best', '--no-playlist', link],
      { timeout: 90000 }, (err, stdout) => {
        const url = String(stdout || '').trim().split('\n')[0];
        resolve(/^https?:\/\//.test(url) ? url : '');
      });
  });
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
    if (/(youtube\.com|youtu\.be)/i.test(link)) direto = await viaYtDlp(link).catch(() => '');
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
