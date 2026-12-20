'use strict';
// Baixar vídeo do YouTube com yt-dlp usando os cookies guardados
// no item download-youtube (criptografados no MongoDB).
const store = require('./store');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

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

async function baixarYoutube(link) {
  const item = store.all().find((i) => i.alias === 'download-youtube' && i.enabled !== false);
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

module.exports = { baixarYoutube };
