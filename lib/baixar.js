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

// ---------- NOVO (20/12/2026): baixar o arquivo DE VERDADE para o disco ----------
// O link direto do Google (googlevideo.com) é amarrado no endereço de internet
// de quem pediu: gerado para este servidor, o bot/WhatsApp busca de outro
// endereço e o Google recusa (403), principalmente em arquivo grande.
// Correção: o yt-dlp baixa o arquivo em pedaços para o disco temporário
// (nunca inteiro na memória) e a Chave Mestra serve pelo link dela mesma
// (/midia-arquivo/:id), igual já faz com imagem. Nada do que existia foi tirado:
// baixarYoutube continua igual para quem já usa.
const crypto = require('crypto');

const LIMITE_ARQUIVO = 1900 * 1024 * 1024; // teto de segurança do download
const arquivos = new Map(); // id -> { caminho, mime, tamanho, ate }

function limparArquivos() {
  const agora = Date.now();
  for (const [id, a] of arquivos) {
    if (a.ate < agora) {
      arquivos.delete(id);
      fs.unlink(a.caminho, () => {});
    }
  }
}

function pegarArquivo(id) {
  const a = arquivos.get(String(id || '').replace(/\.(mp4|m4a|mp3)$/i, ''));
  if (!a || a.ate < Date.now()) return null;
  return a;
}

// Baixa o vídeo do YouTube para o disco e devolve { id, tamanho } ou null.
// Formato: mp4 até 720p quando existir (filme inteiro em 1080p estoura o que
// o WhatsApp aceita e o disco do Render); se não tiver, o melhor mp4 que houver.
async function baixarYoutubeArquivo(link) {
  const item = store.all().find((i) => i.alias === 'download-youtube' && i.enabled !== false);
  if (!item || !item.apiKey) return null;
  limparArquivos();
  const cookies = path.join(os.tmpdir(), 'yt-cookies.txt');
  fs.writeFileSync(cookies, item.apiKey);
  const bin = await garantirYtDlp();
  const id = crypto.randomBytes(12).toString('hex');
  const destino = path.join(os.tmpdir(), 'cm-video-' + id + '.mp4');
  let ffmpeg = '';
  try { ffmpeg = require('ffmpeg-static') || ''; } catch { /* sem ffmpeg embutido */ }
  const ok = await new Promise((resolve) => {
    execFile(bin, ['--cookies', cookies, '--js-runtimes', 'node', '--remote-components', 'ejs:github',
      ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
      '-f', 'best[ext=mp4][height<=720]/best[ext=mp4]/best', '--no-playlist',
      '--max-filesize', String(LIMITE_ARQUIVO), '-o', destino, link],
      { timeout: 15 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 }, (err) => resolve(!err));
  });
  let tamanho = 0;
  try { tamanho = fs.statSync(destino).size; } catch { tamanho = 0; }
  if (!ok || !tamanho) {
    fs.unlink(destino, () => {});
    return null;
  }
  arquivos.set(id, { caminho: destino, mime: 'video/mp4', tamanho, ate: Date.now() + 15 * 60 * 1000 });
  return { id, tamanho };
}

// NOVO (20/12/2026): baixa SÓ O ÁUDIO do YouTube para o disco (música/áudio
// falado). Mesmo jeito do vídeo: arquivo de verdade, servido pela própria
// Chave Mestra em /midia-arquivo/:id, expira em 15 minutos.
async function baixarYoutubeAudioArquivo(link) {
  const item = store.all().find((i) => i.alias === 'download-youtube' && i.enabled !== false);
  if (!item || !item.apiKey) return null;
  limparArquivos();
  const cookies = path.join(os.tmpdir(), 'yt-cookies.txt');
  fs.writeFileSync(cookies, item.apiKey);
  const bin = await garantirYtDlp();
  const id = crypto.randomBytes(12).toString('hex');
  const base = path.join(os.tmpdir(), 'cm-audio-' + id);
  const ok = await new Promise((resolve) => {
    execFile(bin, ['--cookies', cookies, '--js-runtimes', 'node', '--remote-components', 'ejs:github',
      '-f', 'bestaudio[ext=m4a]/bestaudio', '--no-playlist',
      '--max-filesize', String(LIMITE_ARQUIVO), '-o', base + '.%(ext)s', link],
      { timeout: 15 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 }, (err) => resolve(!err));
  });
  let destino = '';
  try { destino = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('cm-audio-' + id + '.')).map((f) => path.join(os.tmpdir(), f))[0] || ''; } catch { destino = ''; }
  let tamanho = 0;
  try { tamanho = destino ? fs.statSync(destino).size : 0; } catch { tamanho = 0; }
  if (!ok || !tamanho) {
    if (destino) fs.unlink(destino, () => {});
    return null;
  }
  const mime = /\.mp3$/i.test(destino) ? 'audio/mpeg' : 'audio/mp4';
  arquivos.set(id, { caminho: destino, mime, tamanho, ate: Date.now() + 15 * 60 * 1000 });
  return { id, tamanho };
}

// NOVO (21/12/2026, aprovado pelo dono): trecho curto do YouTube para a IA
// de visão olhar vídeo que veio com link, sem baixar o vídeo inteiro.
// Até 90 segundos, arquivo temporário apagado em 2 minutos.
async function baixarTrechoYoutubeArquivo(link, segundos = 90, timeoutMs = 35000) {
  const item = store.all().find((i) => i.alias === 'download-youtube' && i.enabled !== false);
  if (!item || !item.apiKey) return null;
  limparArquivos();
  const cookies = path.join(os.tmpdir(), 'yt-cookies.txt');
  fs.writeFileSync(cookies, item.apiKey);
  const bin = await garantirYtDlp();
  const id = crypto.randomBytes(12).toString('hex');
  const destino = path.join(os.tmpdir(), 'cm-trecho-' + id + '.mp4');
  // NOVO (21/12/2026): cortar trecho exige ffmpeg e ele nao esta no PATH
  // do Render; apontar o embutido, igual o trecho de link social ja faz.
  let ffmpeg = '';
  try { ffmpeg = require('ffmpeg-static') || ''; } catch { /* sem ffmpeg embutido */ }
  const ok = await new Promise((resolve) => {
    execFile(bin, ['--cookies', cookies, '--js-runtimes', 'node', '--remote-components', 'ejs:github',
      ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
      '-f', 'best[ext=mp4][height<=480]/best[ext=mp4]/best', '--no-playlist',
      '--download-sections', '*0-' + Math.max(10, Math.min(segundos, 90)),
      '--max-filesize', String(8 * 1024 * 1024), '-o', destino, link],
      { timeout: Math.max(5000, timeoutMs), maxBuffer: 4 * 1024 * 1024 },
      (err, so, se) => { if (err) logYtdlp('yt-trecho', err, se, 'ffmpeg=' + (ffmpeg || 'VAZIO')); resolve(!err); });
  });
  let tamanho = 0;
  try { tamanho = fs.statSync(destino).size; } catch { tamanho = 0; }
  if (ok && !tamanho) console.warn('[yt-trecho] yt-dlp saiu sem erro mas nao criou o arquivo (max-filesize ou nome do arquivo)');
  if (!ok || !tamanho || tamanho > 8 * 1024 * 1024) {
    fs.unlink(destino, () => {});
    return null;
  }
  const timer = setTimeout(() => fs.unlink(destino, () => {}), 2 * 60 * 1000);
  if (timer.unref) timer.unref();
  return { caminho: destino, tamanho };
}

module.exports = { baixarYoutube, baixarYoutubeArquivo, baixarYoutubeAudioArquivo, baixarTrechoYoutubeArquivo, pegarArquivo };


// NOVO (21/12/2026): vídeo de link social pelo yt-dlp que a casa já usa,
// sem conta nem cookie. A API de download devolvia videoUrl quebrado
// (snapsave.app&dl=1) e a visão nunca recebia o trecho.
async function baixarTrechoYtdlpArquivo(link, segundos = 90, timeoutMs = 35000, aliasCookies = '', semCorte = false) {
  const bin = await garantirYtDlp();
  // NOVO (21/12/2026): cookies de conta descartavel (Instagram) quando houver item.
  let cookiesArquivo = '';
  if (aliasCookies) {
    const itemC = store.all().find((i) => i.alias === aliasCookies && i.enabled !== false);
    if (itemC && itemC.apiKey) {
      cookiesArquivo = path.join(os.tmpdir(), 'cookies-' + aliasCookies + '-' + Date.now().toString(36) + '.txt');
      fs.writeFileSync(cookiesArquivo, itemC.apiKey);
    }
  }
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const saida = path.join(os.tmpdir(), `cm-trecho-link-${id}.mp4`);
  let ffmpeg = '';
  try { ffmpeg = require('ffmpeg-static') || ''; } catch { /* sem ffmpeg embutido */ }
  const args = [
    '--no-playlist', '--no-warnings',
    ...(cookiesArquivo ? ['--cookies', cookiesArquivo] : []),
    ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
    '-f', 'best[ext=mp4][height<=480]/best[ext=mp4]/best',
    ...(semCorte ? [] : ['--download-sections', `*0-${segundos}`]), // NOVO: reel baixa inteiro, ffmpeg cortando deu segfault no Render
    '--max-filesize', '32M',
    '-o', saida, link,
  ];
  const ok = await new Promise((resolve) => {
    execFile(bin, args, { timeout: Math.max(5000, timeoutMs), maxBuffer: 4 * 1024 * 1024 },
      (err, so, se) => { if (err) logYtdlp('link-trecho', err, se); resolve(!err); });
  });
  if (cookiesArquivo) fs.unlink(cookiesArquivo, () => {});
  let tamanho = 0;
  try { tamanho = fs.statSync(saida).size; } catch { tamanho = 0; }
  if (!ok || !tamanho) { fs.unlink(saida, () => {}); return null; }
  const timer = setTimeout(() => fs.unlink(saida, () => {}), 2 * 60 * 1000);
  if (timer.unref) timer.unref();
  return { caminho: saida, buf: fs.readFileSync(saida), mime: 'video/mp4' };
}

// NOVO (21/12/2026): log do motivo quando o yt-dlp falha. Vai SO pro log da
// casa (Render), nunca pro grupo. Nao imprime cookie nem argumentos.
function logYtdlp(rotulo, err, stderr, extra = '') {
  const fim = String(stderr || '').split('\n').filter(Boolean).slice(-6).join(' | ').slice(0, 800);
  console.warn(`[${rotulo}] code=${err?.code ?? 'ok'} killed=${!!err?.killed} ${extra} stderr=${fim}`);
}

// NOVO (21/12/2026): reserva do YouTube SEM cortar e SEM ffmpeg. Mesmos
// argumentos do baixarYoutubeArquivo (provado no !yt), teto de 30 MB e relogio
// curto. Cookie em arquivo proprio de cada chamada, para duas chamadas ao
// mesmo tempo nao pisarem uma na outra (o yt-dlp reescreve o arquivo de cookie).
async function baixarYoutubePequenoArquivo(link, timeoutMs = 30000) {
  const item = store.all().find((i) => i.alias === 'download-youtube' && i.enabled !== false);
  if (!item || !item.apiKey) return null;
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const cookies = path.join(os.tmpdir(), 'yt-cookies-' + id + '.txt');
  fs.writeFileSync(cookies, item.apiKey);
  const bin = await garantirYtDlp();
  const destino = path.join(os.tmpdir(), 'cm-pequeno-' + id + '.mp4');
  await new Promise((resolve) => {
    execFile(bin, ['--cookies', cookies, '--js-runtimes', 'node', '--remote-components', 'ejs:github',
      '-f', 'best[ext=mp4][height<=480]/best[ext=mp4][height<=720]/best[ext=mp4]', '--no-playlist',
      '--max-filesize', String(30 * 1024 * 1024), '-o', destino, link],
      { timeout: Math.max(5000, timeoutMs), maxBuffer: 4 * 1024 * 1024 },
      (err, so, se) => { if (err) logYtdlp('yt-pequeno', err, se); resolve(); });
  });
  fs.unlink(cookies, () => {});
  let tamanho = 0;
  try { tamanho = fs.statSync(destino).size; } catch { tamanho = 0; }
  if (!tamanho) { fs.unlink(destino, () => {}); return null; }
  const timer = setTimeout(() => fs.unlink(destino, () => {}), 2 * 60 * 1000);
  if (timer.unref) timer.unref();
  return { caminho: destino, tamanho };
}
// NOVO (23/12/2026, aprovado pelo dono): trecho do Google Drive.
// yt-dlp nao corta Drive (download-sections falha) e o filme inteiro
// estoura o teto. Caminho certo: baixar so o comeco do arquivo com
// Range (primeiros MB) e entregar pra IA ouvir. Arquivo publico do
// Drive baixa em drive.usercontent.google.com com confirm=t.
async function baixarTrechoDriveArquivo(link, timeoutMs = 45000) {
  const m = String(link || '').match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?[^#]*id=)([\w-]{10,})/i)
    || String(link || '').match(/[?&]id=([\w-]{10,})/i);
  if (!m) return null;
  const id = m[1];
  // NOVO (23/12/2026): download direto sem chave devolve pagina HTML
  // "Can't download file" (provado ao vivo). Com a chave Drive
  // cadastrada na casa (google-drive), a API entrega o arquivo.
  const itemDrive = store.all().find((i) => /drive/i.test(i.alias || '') && i.apiKey && i.enabled !== false);
  console.warn('[drive-trecho] chave=' + (itemDrive ? itemDrive.alias : 'nenhuma'));
  const url = itemDrive && itemDrive.apiKey
    ? 'https://www.googleapis.com/drive/v3/files/' + id + '?alt=media&key=' + encodeURIComponent(itemDrive.apiKey)
    : 'https://drive.usercontent.google.com/download?id=' + id + '&export=download&confirm=t';
  const teto = 7 * 1024 * 1024;
  try {
    const r = await fetch(url, {
      headers: { Range: 'bytes=0-' + (teto - 1) },
      signal: AbortSignal.timeout(Math.max(5000, timeoutMs)),
      redirect: 'follow',
    });
    if (!r.ok && r.status !== 206) { console.warn('[drive-trecho] status=' + r.status); return null; }
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 8 * 1024 * 1024) { console.warn('[drive-trecho] tamanho=' + buf.length); return null; }
    // pagina de aviso/HTML nao e video: confere assinatura mp4/webm
    const cabeca = buf.slice(0, 16).toString('latin1');
    const ehVideo = cabeca.includes('ftyp') || buf[0] === 0x1a;
    if (!ehVideo) { console.warn('[drive-trecho] nao e video, cabeca=' + cabeca.replace(/[^\x20-\x7e]/g, '.')); return null; }
    console.warn('[drive-trecho] ok bytes=' + buf.length);
    return { buf, mime: buf[0] === 0x1a ? 'video/webm' : 'video/mp4' };
  } catch (e) {
    console.warn('[drive-trecho] erro=' + String(e && e.message || e).slice(0, 200));
    return null;
  }
}
module.exports.baixarTrechoDriveArquivo = baixarTrechoDriveArquivo;
module.exports.baixarYoutubePequenoArquivo = baixarYoutubePequenoArquivo;
module.exports.logYtdlp = logYtdlp;
module.exports.baixarTrechoYtdlpArquivo = baixarTrechoYtdlpArquivo;

// NOVO (23/12/2026, reforco do trecho Drive, so acrescentando):
// 1) le no maximo os primeiros 7 MB em fluxo e cancela o resto, mesmo
//    se o servidor ignorar o Range (antes baixava o filme inteiro na
//    memoria e so depois desistia pelo tamanho);
// 2) tenta as duas portas: API com a chave Drive cadastrada e download
//    direto; se uma falhar, a outra ainda tem chance;
// 3) devolve o motivo exato de cada porta em { erro } quando nao baixa,
//    pra rota /diag-drive mostrar a verdade em vez de erro vazio.
// A funcao anterior continua inteira acima; esta passa a ser a exportada.
let ultimoDiagDrive = null;
async function lerAteTeto(resposta, teto) {
  if (!resposta.body || typeof resposta.body.getReader !== 'function') {
    return Buffer.from(await resposta.arrayBuffer()).slice(0, teto);
  }
  const leitor = resposta.body.getReader();
  const pedacos = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    if (value && value.length) {
      const falta = teto - total;
      pedacos.push(Buffer.from(value.slice(0, falta)));
      total += Math.min(value.length, falta);
      if (total >= teto) { try { await leitor.cancel(); } catch {} break; }
    }
  }
  return Buffer.concat(pedacos);
}
function mimeDoTrecho(buf) {
  const cabeca = buf.slice(0, 4096).toString('latin1');
  if (cabeca.slice(4, 8) === 'ftyp') return cabeca.slice(8, 12).startsWith('qt') ? 'video/quicktime' : 'video/mp4';
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return cabeca.includes('matroska') ? 'video/x-matroska' : 'video/webm';
  }
  if (cabeca.startsWith('RIFF') && cabeca.slice(8, 12) === 'AVI ') return 'video/x-msvideo';
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && (buf[3] === 0xba || buf[3] === 0xb3)) return 'video/mpeg';
  return null;
}
async function baixarTrechoDriveArquivoV2(link, timeoutMs = 45000) {
  const m = String(link || '').match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?[^#]*id=)([\w-]{10,})/i)
    || String(link || '').match(/[?&]id=([\w-]{10,})/i);
  if (!m) { ultimoDiagDrive = { motivo: 'link sem id do Drive' }; return { erro: 'link sem id do Drive' }; }
  const id = m[1];
  const itemDrive = store.all().find((i) => /drive/i.test(i.alias || '') && i.apiKey && i.enabled !== false);
  const portas = [];
  if (itemDrive && itemDrive.apiKey) {
    portas.push({ nome: 'api-drive(' + itemDrive.alias + ')', url: 'https://www.googleapis.com/drive/v3/files/' + id + '?alt=media&key=' + encodeURIComponent(itemDrive.apiKey) });
  }
  portas.push({ nome: 'download-direto', url: 'https://drive.usercontent.google.com/download?id=' + id + '&export=download&confirm=t' });
  const teto = 7 * 1024 * 1024;
  const motivos = [];
  for (const porta of portas) {
    try {
      const r = await fetch(porta.url, {
        headers: { Range: 'bytes=0-' + (teto - 1) },
        signal: AbortSignal.timeout(Math.max(5000, Math.floor(timeoutMs / portas.length))),
        redirect: 'follow',
      });
      const tipo = String(r.headers.get('content-type') || '');
      if (!r.ok && r.status !== 206) {
        motivos.push(porta.nome + ': status ' + r.status + ' ' + tipo);
        try { if (r.body) await r.body.cancel(); } catch {}
        continue;
      }
      const buf = await lerAteTeto(r, teto);
      const mime = buf.length ? mimeDoTrecho(buf) : null;
      if (!mime) {
        motivos.push(porta.nome + ': status ' + r.status + ', ' + buf.length + ' bytes, nao e video (' + (tipo || 'sem tipo') + ')');
        continue;
      }
      ultimoDiagDrive = { porta: porta.nome, status: r.status, bytes: buf.length, mime, motivosAntes: motivos };
      console.warn('[drive-trecho] ok porta=' + porta.nome + ' bytes=' + buf.length + ' mime=' + mime);
      return { buf, mime };
    } catch (e) {
      motivos.push(porta.nome + ': ' + String(e && e.message || e).slice(0, 160));
    }
  }
  ultimoDiagDrive = { motivos };
  console.warn('[drive-trecho] falhou: ' + motivos.join(' | '));
  return { erro: motivos.join(' | ') || 'nao baixou' };
}
module.exports.baixarTrechoDriveArquivo = baixarTrechoDriveArquivoV2;
module.exports.ultimoDiagDrive = () => ultimoDiagDrive;

// NOVO (24/12/2026, aprovado pelo dono): conserto do audio do YouTube.
// Video baixava e audio-only quebrava, e a funcao de audio engolia o
// erro do yt-dlp (sem log nao dava pra saber o motivo). So acrescentando,
// a funcao anterior continua inteira acima; esta passa a ser a exportada:
// 1) toda falha do yt-dlp vai pro log da casa (logYtdlp, igual aos
//    trechos) e fica guardada pra rota /v1/diag-audio-yt mostrar;
// 2) yt-dlp guardado em /tmp com mais de 3 dias e rebaixado da versao
//    mais nova antes de usar (o cache antigo nunca atualizava);
// 3) seletor de audio com reservas: formato atual, depois outros
//    clientes do YouTube, depois o mp4 progressivo (que baixa) com o
//    ffmpeg embutido tirando so o audio em m4a.
let ultimoErroAudioYt = null;
let ultimoOkAudioYt = null;
let ytDlpAtualizando = null;
async function garantirYtDlpAtualizado() {
  const bin = await garantirYtDlp();
  try {
    const idadeMs = Date.now() - fs.statSync(bin).mtimeMs;
    if (idadeMs > 3 * 24 * 60 * 60 * 1000) {
      if (!ytDlpAtualizando) {
        ytDlpAtualizando = (async () => {
          const r = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux', { signal: AbortSignal.timeout(120000) });
          if (!r.ok) throw new Error('status ' + r.status);
          fs.writeFileSync(bin + '.novo', Buffer.from(await r.arrayBuffer()), { mode: 0o755 });
          fs.renameSync(bin + '.novo', bin);
          console.warn('[yt-audio] yt-dlp atualizado (binario tinha ' + Math.round(idadeMs / 86400000) + ' dias)');
        })().catch((e) => console.warn('[yt-audio] nao atualizei o yt-dlp: ' + String(e && e.message || e).slice(0, 160)))
          .finally(() => { ytDlpAtualizando = null; });
      }
      await ytDlpAtualizando;
    }
  } catch { /* sem conseguir conferir a idade, usa o binario que ja tem */ }
  return bin;
}
function rodarYtdlpAudio(bin, args, rotulo, timeoutMs) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, so, se) => {
      if (err) {
        logYtdlp(rotulo, err, se);
        ultimoErroAudioYt = {
          em: new Date().toISOString(), rotulo,
          code: err.code ?? null, killed: !!err.killed,
          stderr: String(se || '').split('\n').filter(Boolean).slice(-6).join(' | ').slice(0, 800),
        };
      }
      resolve(!err);
    });
  });
}
async function converterParaM4a(entrada, saida) {
  let ffmpeg = '';
  try { ffmpeg = require('ffmpeg-static') || ''; } catch { /* sem ffmpeg embutido */ }
  if (!ffmpeg) return false;
  return new Promise((resolve) => {
    execFile(ffmpeg, ['-y', '-i', entrada, '-vn', '-c:a', 'aac', '-b:a', '128k', saida],
      { timeout: 10 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 },
      (err, so, se) => {
        if (err) {
          console.warn('[yt-audio] ffmpeg nao converteu: ' + String(se || '').split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 400));
          ultimoErroAudioYt = { em: new Date().toISOString(), rotulo: 'yt-audio-ffmpeg', code: err.code ?? null, killed: !!err.killed, stderr: String(se || '').split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 400) };
        }
        resolve(!err);
      });
  });
}
async function baixarYoutubeAudioArquivoV2(link) {
  const item = store.all().find((i) => i.alias === 'download-youtube' && i.enabled !== false);
  if (!item || !item.apiKey) return null;
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const cookies = path.join(os.tmpdir(), 'yt-cookies-audio-' + id + '.txt');
  fs.writeFileSync(cookies, item.apiKey);
  const bin = await garantirYtDlpAtualizado();
  const base = path.join(os.tmpdir(), 'cm-audio-' + id);
  const comum = ['--cookies', cookies, '--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '--no-playlist', '--no-progress', '--max-filesize', String(LIMITE_ARQUIVO)];
  const tentativas = [
    { rotulo: 'yt-audio', timeoutMs: 15 * 60 * 1000, args: [...comum, '-f', 'bestaudio[ext=m4a]/bestaudio'] },
    { rotulo: 'yt-audio-cliente', timeoutMs: 5 * 60 * 1000, args: [...comum, '--extractor-args', 'youtube:player_client=android_vr,web_safari,web', '-f', 'bestaudio[ext=m4a]/bestaudio/best[ext=mp4]/best'] },
    { rotulo: 'yt-audio-progressivo', timeoutMs: 10 * 60 * 1000, args: [...comum, '-f', 'best[ext=mp4][height<=360]/best[ext=mp4]/best'] },
  ];
  let destino = '';
  try {
    for (let n = 0; n < tentativas.length && !destino; n++) {
      const t = tentativas[n];
      const prefixo = 'cm-audio-' + id + '-t' + (n + 1) + '.';
      const ok = await rodarYtdlpAudio(bin, [...t.args, '-o', path.join(os.tmpdir(), prefixo + '%(ext)s'), link], t.rotulo, t.timeoutMs);
      let achado = '';
      try { achado = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(prefixo) && !f.endsWith('.part')).map((f) => path.join(os.tmpdir(), f))[0] || ''; } catch { achado = ''; }
      let tamanhoAchado = 0;
      try { tamanhoAchado = achado ? fs.statSync(achado).size : 0; } catch { tamanhoAchado = 0; }
      if (ok && tamanhoAchado) {
        destino = achado;
        ultimoOkAudioYt = { em: new Date().toISOString(), rotulo: t.rotulo, bytes: tamanhoAchado, arquivo: path.basename(achado) };
        console.warn('[yt-audio] ok tentativa=' + t.rotulo + ' bytes=' + tamanhoAchado);
      } else {
        if (achado) fs.unlink(achado, () => {});
        if (ok && !tamanhoAchado) console.warn('[' + t.rotulo + '] yt-dlp saiu sem erro mas nao criou o arquivo');
      }
    }
  } finally {
    fs.unlink(cookies, () => {});
  }
  if (!destino) return null;
  // O bot entrega sempre .m4a: se veio outro formato (webm/opus ou o mp4
  // progressivo com video junto), o ffmpeg embutido tira so o audio.
  if (!/\.(m4a|mp3)$/i.test(destino)) {
    const m4a = base + '.m4a';
    if (await converterParaM4a(destino, m4a)) {
      let tamanhoM4a = 0;
      try { tamanhoM4a = fs.statSync(m4a).size; } catch { tamanhoM4a = 0; }
      if (tamanhoM4a) { fs.unlink(destino, () => {}); destino = m4a; }
    }
  }
  let tamanho = 0;
  try { tamanho = fs.statSync(destino).size; } catch { tamanho = 0; }
  if (!tamanho) { fs.unlink(destino, () => {}); return null; }
  const mime = /\.mp3$/i.test(destino) ? 'audio/mpeg' : /\.webm$/i.test(destino) ? 'audio/webm' : 'audio/mp4';
  arquivos.set(id, { caminho: destino, mime, tamanho, ate: Date.now() + 15 * 60 * 1000 });
  return { id, tamanho };
}
module.exports.baixarYoutubeAudioArquivo = baixarYoutubeAudioArquivoV2;
module.exports.ultimoErroAudioYt = () => ultimoErroAudioYt;
module.exports.ultimoOkAudioYt = () => ultimoOkAudioYt;

// NOVO (24/12/2026, aprovado pelo dono): geo-bypass Brasil + pulo rapido
// de video indisponivel. Os videos brasileiros da busca (caso Digobel de
// Natal) voltavam "Video unavailable" a partir do Render, e a casa tentava
// 3 seletores em cada um dos 5 candidatos: 160s, acima do teto de 60-80s
// do grupo. So acrescentando, as funcoes anteriores continuam inteiras
// acima; estas passam a ser as exportadas:
// 1) toda tentativa pede como Brasil (--geo-bypass-country BR);
// 2) se o yt-dlp disser que o video esta indisponivel, pula os seletores
//    restantes daquele candidato e vai rapido pro proximo da busca;
// 3) antes de desistir do candidato, uma reserva SEM cookies com geo BR
//    (a conta dos cookies pode ser o motivo do bloqueio regional);
// 4) candidato confirmado indisponivel fica lembrado por 30 min, pra
//    reserva de link direto do video nao repetir a mesma tentativa lenta;
// 5) retries zerados e socket-timeout curto: indisponivel responde
//    rapido em vez de insistir. Download que anda nao e cortado por isso.
const indisponiveisYt = new Map(); // link -> quando foi confirmado indisponivel
let ultimoGeoYt = null;
function ehIndisponivelYt(texto) {
  return /video unavailable|content isn.t available|not available in your country|blocked it in your country|geo.?restrict/i.test(String(texto || ''));
}
function marcadoIndisponivelYt(link) {
  const quando = indisponiveisYt.get(String(link || ''));
  if (!quando) return false;
  if (Date.now() - quando > 30 * 60 * 1000) { indisponiveisYt.delete(String(link || '')); return false; }
  return true;
}
function rodarYtdlpGeo(bin, args, rotulo, timeoutMs) {
  const inicio = Date.now();
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, so, se) => {
      const stderr = String(se || '').split('\n').filter(Boolean).slice(-6).join(' | ').slice(0, 800);
      const indisponivel = !!err && ehIndisponivelYt(se);
      if (err) {
        logYtdlp(rotulo, err, se);
        ultimoErroAudioYt = { em: new Date().toISOString(), rotulo, code: err.code ?? null, killed: !!err.killed, stderr };
      }
      ultimoGeoYt = {
        em: new Date().toISOString(), rotulo, ok: !err, indisponivel,
        ms: Date.now() - inicio, stderr: err ? stderr : '',
      };
      console.warn('[yt-geo] ' + rotulo + ' ok=' + !err + ' indisponivel=' + indisponivel + ' ms=' + (Date.now() - inicio));
      resolve({ ok: !err, indisponivel, stdout: String(so || '') });
    });
  });
}
const ARGS_GEO_BR = ['--geo-bypass-country', 'BR', '--socket-timeout', '10',
  '--retries', '0', '--fragment-retries', '3', '--extractor-retries', '0', '--no-warnings'];
async function baixarYoutubeAudioArquivoV3(link) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-geo] audio pulado, ja confirmado indisponivel: ' + link); return null; }
  const item = store.all().find((i) => i.alias === 'download-youtube' && i.enabled !== false);
  if (!item || !item.apiKey) return null;
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const cookies = path.join(os.tmpdir(), 'yt-cookies-audio-' + id + '.txt');
  fs.writeFileSync(cookies, item.apiKey);
  const bin = await garantirYtDlpAtualizado();
  const base = path.join(os.tmpdir(), 'cm-audio-' + id);
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '--no-playlist', '--no-progress', '--max-filesize', String(LIMITE_ARQUIVO), ...ARGS_GEO_BR];
  const tentativas = [
    { rotulo: 'yt-audio-geo', timeoutMs: 15 * 60 * 1000, args: ['--cookies', cookies, ...comum, '-f', 'bestaudio[ext=m4a]/bestaudio'] },
    { rotulo: 'yt-audio-geo-cliente', timeoutMs: 5 * 60 * 1000, args: ['--cookies', cookies, ...comum, '--extractor-args', 'youtube:player_client=android_vr,web_safari,web', '-f', 'bestaudio[ext=m4a]/bestaudio/best[ext=mp4]/best'] },
    { rotulo: 'yt-audio-geo-progressivo', timeoutMs: 10 * 60 * 1000, args: ['--cookies', cookies, ...comum, '-f', 'best[ext=mp4][height<=360]/best[ext=mp4]/best'] },
    { rotulo: 'yt-audio-geo-sem-cookies', reserva: true, timeoutMs: 15 * 60 * 1000, args: [...comum, '-f', 'bestaudio[ext=m4a]/bestaudio'] },
  ];
  let destino = '';
  let reservaFeita = false;
  try {
    for (let n = 0; n < tentativas.length && !destino; n++) {
      const t = tentativas[n];
      if (t.reserva && reservaFeita) continue;
      if (t.reserva) reservaFeita = true;
      const prefixo = 'cm-audio-' + id + '-g' + (n + 1) + '.';
      const r = await rodarYtdlpGeo(bin, [...t.args, '-o', path.join(os.tmpdir(), prefixo + '%(ext)s'), link], t.rotulo, t.timeoutMs);
      let achado = '';
      try { achado = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(prefixo) && !f.endsWith('.part')).map((f) => path.join(os.tmpdir(), f))[0] || ''; } catch { achado = ''; }
      let tamanhoAchado = 0;
      try { tamanhoAchado = achado ? fs.statSync(achado).size : 0; } catch { tamanhoAchado = 0; }
      if (r.ok && tamanhoAchado) {
        destino = achado;
        ultimoOkAudioYt = { em: new Date().toISOString(), rotulo: t.rotulo, bytes: tamanhoAchado, arquivo: path.basename(achado) };
        console.warn('[yt-geo] audio ok tentativa=' + t.rotulo + ' bytes=' + tamanhoAchado);
      } else {
        if (achado) fs.unlink(achado, () => {});
        if (r.indisponivel) {
          if (!reservaFeita) { n = tentativas.length - 2; continue; } // pula os seletores e cai na reserva sem cookies
          indisponiveisYt.set(String(link || ''), Date.now());
          console.warn('[yt-geo] audio indisponivel confirmado, pulando seletores restantes: ' + link);
          break;
        }
      }
    }
  } finally {
    fs.unlink(cookies, () => {});
  }
  if (!destino) return null;
  if (!/\.(m4a|mp3)$/i.test(destino)) {
    const m4a = base + '.m4a';
    if (await converterParaM4a(destino, m4a)) {
      let tamanhoM4a = 0;
      try { tamanhoM4a = fs.statSync(m4a).size; } catch { tamanhoM4a = 0; }
      if (tamanhoM4a) { fs.unlink(destino, () => {}); destino = m4a; }
    }
  }
  let tamanho = 0;
  try { tamanho = fs.statSync(destino).size; } catch { tamanho = 0; }
  if (!tamanho) { fs.unlink(destino, () => {}); return null; }
  const mime = /\.mp3$/i.test(destino) ? 'audio/mpeg' : /\.webm$/i.test(destino) ? 'audio/webm' : 'audio/mp4';
  arquivos.set(id, { caminho: destino, mime, tamanho, ate: Date.now() + 15 * 60 * 1000 });
  return { id, tamanho };
}
async function baixarYoutubeArquivoV3(link) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-geo] video pulado, ja confirmado indisponivel: ' + link); return null; }
  const item = store.all().find((i) => i.alias === 'download-youtube' && i.enabled !== false);
  if (!item || !item.apiKey) return null;
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const cookies = path.join(os.tmpdir(), 'yt-cookies-video-' + id + '.txt');
  fs.writeFileSync(cookies, item.apiKey);
  const bin = await garantirYtDlpAtualizado();
  let ffmpeg = '';
  try { ffmpeg = require('ffmpeg-static') || ''; } catch { /* sem ffmpeg embutido */ }
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
    '-f', 'best[ext=mp4][height<=720]/best[ext=mp4]/best', '--no-playlist', '--no-progress',
    '--max-filesize', String(LIMITE_ARQUIVO), ...ARGS_GEO_BR];
  const tentativas = [
    { rotulo: 'yt-video-geo', args: ['--cookies', cookies, ...comum] },
    { rotulo: 'yt-video-geo-sem-cookies', reserva: true, args: [...comum] },
  ];
  let destino = '';
  let reservaFeita = false;
  try {
    for (let n = 0; n < tentativas.length && !destino; n++) {
      const t = tentativas[n];
      if (t.reserva && reservaFeita) continue;
      if (t.reserva) reservaFeita = true;
      const saida = path.join(os.tmpdir(), 'cm-video-' + id + '-g' + (n + 1) + '.mp4');
      const r = await rodarYtdlpGeo(bin, [...t.args, '-o', saida, link], t.rotulo, 15 * 60 * 1000);
      let tamanhoSaida = 0;
      try { tamanhoSaida = fs.statSync(saida).size; } catch { tamanhoSaida = 0; }
      if (r.ok && tamanhoSaida) {
        destino = saida;
        console.warn('[yt-geo] video ok tentativa=' + t.rotulo + ' bytes=' + tamanhoSaida);
      } else {
        fs.unlink(saida, () => {});
        if (r.indisponivel) {
          if (!reservaFeita) { n = 0; continue; }
          indisponiveisYt.set(String(link || ''), Date.now());
          console.warn('[yt-geo] video indisponivel confirmado, pulando o resto: ' + link);
          break;
        }
      }
    }
  } finally {
    fs.unlink(cookies, () => {});
  }
  if (!destino) return null;
  let tamanho = 0;
  try { tamanho = fs.statSync(destino).size; } catch { tamanho = 0; }
  if (!tamanho) { fs.unlink(destino, () => {}); return null; }
  arquivos.set(id, { caminho: destino, mime: 'video/mp4', tamanho, ate: Date.now() + 15 * 60 * 1000 });
  return { id, tamanho };
}
async function baixarYoutubeV3(link) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-geo] link direto pulado, ja confirmado indisponivel: ' + link); return ''; }
  const item = store.all().find((i) => i.alias === 'download-youtube' && i.enabled !== false);
  if (!item || !item.apiKey) return '';
  const id = crypto.randomBytes(12).toString('hex');
  const cookies = path.join(os.tmpdir(), 'yt-cookies-link-' + id + '.txt');
  fs.writeFileSync(cookies, item.apiKey);
  const bin = await garantirYtDlpAtualizado();
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '-g', '-f', 'best[ext=mp4]/best', '--no-playlist', ...ARGS_GEO_BR];
  const tentativas = [
    { rotulo: 'yt-link-geo', args: ['--cookies', cookies, ...comum] },
    { rotulo: 'yt-link-geo-sem-cookies', reserva: true, args: [...comum] },
  ];
  let reservaFeita = false;
  try {
    for (let n = 0; n < tentativas.length; n++) {
      const t = tentativas[n];
      if (t.reserva && reservaFeita) continue;
      if (t.reserva) reservaFeita = true;
      const r = await rodarYtdlpGeo(bin, [...t.args, link], t.rotulo, 90000);
      const url = String(r.stdout || '').trim().split('\n')[0];
      if (/^https?:\/\//.test(url)) return url;
      if (r.indisponivel) {
        if (!reservaFeita) { n = 0; continue; }
        indisponiveisYt.set(String(link || ''), Date.now());
        break;
      }
    }
  } finally {
    fs.unlink(cookies, () => {});
  }
  return '';
}
module.exports.baixarYoutubeAudioArquivo = baixarYoutubeAudioArquivoV3;
module.exports.baixarYoutubeArquivo = baixarYoutubeArquivoV3;
module.exports.baixarYoutube = baixarYoutubeV3;
module.exports.ultimoGeoYt = () => ultimoGeoYt;

// NOVO (24/12/2026, aprovado pelo dono): rodizio de cookies do YouTube
// (duas contas) + corte de tempo da tentativa indisponivel. O dono
// exportou cookies de uma segunda conta, cadastrados como item reserva
// download-youtube-2, e aprovou as duas coisas juntas:
// 1) toda porta do YouTube le a lista download-youtube +
//    download-youtube-2, nesta ordem, e tenta a segunda conta quando a
//    primeira falhar (indisponivel, sessao morta ou qualquer erro);
// 2) socket-timeout cai de 10 para 3 segundos: na prova da Digobel cada
//    candidato indisponivel levava ~10s (5 candidatos x 2 portas =
//    107,6s, acima do teto de 60-80s do grupo). Download que anda nao e
//    cortado por isso, so a espera de socket parado;
// 3) a reserva SEM cookies so entra quando o erro e de conta/sessao
//    (pediu login, robo, cookie vencido): ai sair sem conta pode
//    destravar. Quando o erro e "video indisponivel", sem cookies ja
//    provou nao destravar (5 de 5 na Digobel) e so gastava ~10s por
//    candidato, entao nao tenta mais nesse caso;
// 4) candidato so fica marcado indisponivel por 30 min depois que TODAS
//    as contas disserem indisponivel.
// So acrescentando: as funcoes V3 continuam inteiras acima; estas V4
// passam a ser as exportadas (audio, video, link direto, trecho e
// pequeno). Os itens download-youtube e download-youtube-2 nao sao
// mexidos, so lidos.
const ALIASES_COOKIES_YT = ['download-youtube', 'download-youtube-2'];
let ultimoRodizioYt = null;
function contasCookiesYt() {
  const todos = store.all();
  return ALIASES_COOKIES_YT
    .map((alias) => todos.find((i) => i.alias === alias && i.enabled !== false && i.apiKey))
    .filter(Boolean);
}
function ehErroDeContaYt(texto) {
  return /sign in|log in|login required|confirm you.?re not a bot|not a bot|cookies? (are|is|have)? ?(expired|invalid|no longer)|age.?restrict|inappropriate for some users/i.test(String(texto || ''));
}
const ARGS_RAPIDO_BR = ['--geo-bypass-country', 'BR', '--socket-timeout', '3',
  '--retries', '0', '--fragment-retries', '3', '--extractor-retries', '0', '--no-warnings'];
function rodarYtdlpRodizio(bin, args, rotulo, timeoutMs) {
  const inicio = Date.now();
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, so, se) => {
      const stderr = String(se || '').split('\n').filter(Boolean).slice(-6).join(' | ').slice(0, 800);
      const indisponivel = !!err && ehIndisponivelYt(se);
      const erroDeConta = !!err && !indisponivel && ehErroDeContaYt(se);
      if (err) {
        logYtdlp(rotulo, err, se);
        ultimoErroAudioYt = { em: new Date().toISOString(), rotulo, code: err.code ?? null, killed: !!err.killed, stderr };
      }
      ultimoGeoYt = {
        em: new Date().toISOString(), rotulo, ok: !err, indisponivel,
        ms: Date.now() - inicio, stderr: err ? stderr : '',
      };
      ultimoRodizioYt = {
        em: new Date().toISOString(), rotulo, ok: !err, indisponivel, erroDeConta,
        ms: Date.now() - inicio, stderr: err ? stderr : '',
      };
      console.warn('[yt-rodizio] ' + rotulo + ' ok=' + !err + ' indisponivel=' + indisponivel
        + ' erroDeConta=' + erroDeConta + ' ms=' + (Date.now() - inicio));
      resolve({ ok: !err, indisponivel, erroDeConta, stdout: String(so || ''), stderr });
    });
  });
}
function arquivoCookiesYt(item, id, rotulo) {
  const cookies = path.join(os.tmpdir(), 'yt-cookies-' + rotulo + '-' + id + '.txt');
  fs.writeFileSync(cookies, item.apiKey);
  return cookies;
}
async function baixarYoutubeAudioArquivoV4(link) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-rodizio] audio pulado, ja confirmado indisponivel: ' + link); return null; }
  const contas = contasCookiesYt();
  if (!contas.length) return null;
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const bin = await garantirYtDlpAtualizado();
  const base = path.join(os.tmpdir(), 'cm-audio-' + id);
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '--no-playlist', '--no-progress', '--max-filesize', String(LIMITE_ARQUIVO), ...ARGS_RAPIDO_BR];
  // Portas na ordem: conta 1, conta 2 e, so se o erro for de conta,
  // sem cookies no fim. Cada conta tenta o seletor principal; seletor
  // reserva (outro cliente, progressivo) so quando o erro nao e
  // indisponivel nem de conta, pra nao gastar tempo a toa.
  const portas = contas.map((item, n) => ({ nome: item.alias, item, n: n + 1 }));
  portas.push({ nome: 'sem-cookies', item: null, n: portas.length + 1, soErroDeConta: true });
  let destino = '';
  let todasIndisponiveis = contas.length > 0;
  let viuErroDeConta = false;
  let tentativas = 0;
  for (const porta of portas) {
    if (destino) break;
    if (porta.soErroDeConta && !viuErroDeConta) {
      console.warn('[yt-rodizio] audio sem cookies pulado: erro nao foi de conta');
      continue;
    }
    const cookies = porta.item ? arquivoCookiesYt(porta.item, id + '-c' + porta.n, 'audio') : '';
    const cabeca = cookies ? ['--cookies', cookies] : [];
    const seletores = [
      { rotulo: 'yt-audio-rodizio-' + porta.nome, timeoutMs: 15 * 60 * 1000, args: [...cabeca, ...comum, '-f', 'bestaudio[ext=m4a]/bestaudio'] },
      { rotulo: 'yt-audio-rodizio-cliente-' + porta.nome, reservaSeletor: true, timeoutMs: 5 * 60 * 1000, args: [...cabeca, ...comum, '--extractor-args', 'youtube:player_client=android_vr,web_safari,web', '-f', 'bestaudio[ext=m4a]/bestaudio/best[ext=mp4]/best'] },
      { rotulo: 'yt-audio-rodizio-progressivo-' + porta.nome, reservaSeletor: true, timeoutMs: 10 * 60 * 1000, args: [...cabeca, ...comum, '-f', 'best[ext=mp4][height<=360]/best[ext=mp4]/best'] },
    ];
    try {
      for (const t of seletores) {
        if (destino) break;
        tentativas += 1;
        const prefixo = 'cm-audio-' + id + '-r' + tentativas + '.';
        const r = await rodarYtdlpRodizio(bin, [...t.args, '-o', path.join(os.tmpdir(), prefixo + '%(ext)s'), link], t.rotulo, t.timeoutMs);
        let achado = '';
        try { achado = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(prefixo) && !f.endsWith('.part')).map((f) => path.join(os.tmpdir(), f))[0] || ''; } catch { achado = ''; }
        let tamanhoAchado = 0;
        try { tamanhoAchado = achado ? fs.statSync(achado).size : 0; } catch { tamanhoAchado = 0; }
        if (r.ok && tamanhoAchado) {
          destino = achado;
          ultimoOkAudioYt = { em: new Date().toISOString(), rotulo: t.rotulo, bytes: tamanhoAchado, arquivo: path.basename(achado) };
          console.warn('[yt-rodizio] audio ok porta=' + porta.nome + ' tentativa=' + t.rotulo + ' bytes=' + tamanhoAchado);
          break;
        }
        if (achado) fs.unlink(achado, () => {});
        if (porta.item && !r.indisponivel) todasIndisponiveis = false;
        if (r.erroDeConta) viuErroDeConta = true;
        if (r.indisponivel || r.erroDeConta) break; // pula os seletores desta porta e vai pra proxima conta
      }
    } finally {
      if (cookies) fs.unlink(cookies, () => {});
    }
  }
  if (!destino) {
    if (todasIndisponiveis) {
      indisponiveisYt.set(String(link || ''), Date.now());
      console.warn('[yt-rodizio] audio indisponivel em todas as contas, marcado por 30 min: ' + link);
    }
    return null;
  }
  if (!/\.(m4a|mp3)$/i.test(destino)) {
    const m4a = base + '.m4a';
    if (await converterParaM4a(destino, m4a)) {
      let tamanhoM4a = 0;
      try { tamanhoM4a = fs.statSync(m4a).size; } catch { tamanhoM4a = 0; }
      if (tamanhoM4a) { fs.unlink(destino, () => {}); destino = m4a; }
    }
  }
  let tamanho = 0;
  try { tamanho = fs.statSync(destino).size; } catch { tamanho = 0; }
  if (!tamanho) { fs.unlink(destino, () => {}); return null; }
  const mime = /\.mp3$/i.test(destino) ? 'audio/mpeg' : /\.webm$/i.test(destino) ? 'audio/webm' : 'audio/mp4';
  arquivos.set(id, { caminho: destino, mime, tamanho, ate: Date.now() + 15 * 60 * 1000 });
  return { id, tamanho };
}
async function baixarYoutubeArquivoV4(link) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-rodizio] video pulado, ja confirmado indisponivel: ' + link); return null; }
  const contas = contasCookiesYt();
  if (!contas.length) return null;
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const bin = await garantirYtDlpAtualizado();
  let ffmpeg = '';
  try { ffmpeg = require('ffmpeg-static') || ''; } catch { /* sem ffmpeg embutido */ }
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
    '-f', 'best[ext=mp4][height<=720]/best[ext=mp4]/best', '--no-playlist', '--no-progress',
    '--max-filesize', String(LIMITE_ARQUIVO), ...ARGS_RAPIDO_BR];
  const portas = contas.map((item, n) => ({ nome: item.alias, item, n: n + 1 }));
  portas.push({ nome: 'sem-cookies', item: null, n: portas.length + 1, soErroDeConta: true });
  let destino = '';
  let todasIndisponiveis = contas.length > 0;
  let viuErroDeConta = false;
  for (const porta of portas) {
    if (destino) break;
    if (porta.soErroDeConta && !viuErroDeConta) {
      console.warn('[yt-rodizio] video sem cookies pulado: erro nao foi de conta');
      continue;
    }
    const cookies = porta.item ? arquivoCookiesYt(porta.item, id + '-c' + porta.n, 'video') : '';
    const saida = path.join(os.tmpdir(), 'cm-video-' + id + '-r' + porta.n + '.mp4');
    try {
      const r = await rodarYtdlpRodizio(bin,
        [...(cookies ? ['--cookies', cookies] : []), ...comum, '-o', saida, link],
        'yt-video-rodizio-' + porta.nome, 15 * 60 * 1000);
      let tamanhoSaida = 0;
      try { tamanhoSaida = fs.statSync(saida).size; } catch { tamanhoSaida = 0; }
      if (r.ok && tamanhoSaida) {
        destino = saida;
        console.warn('[yt-rodizio] video ok porta=' + porta.nome + ' bytes=' + tamanhoSaida);
      } else {
        fs.unlink(saida, () => {});
        if (porta.item && !r.indisponivel) todasIndisponiveis = false;
        if (r.erroDeConta) viuErroDeConta = true;
      }
    } finally {
      if (cookies) fs.unlink(cookies, () => {});
    }
  }
  if (!destino) {
    if (todasIndisponiveis) {
      indisponiveisYt.set(String(link || ''), Date.now());
      console.warn('[yt-rodizio] video indisponivel em todas as contas, marcado por 30 min: ' + link);
    }
    return null;
  }
  let tamanho = 0;
  try { tamanho = fs.statSync(destino).size; } catch { tamanho = 0; }
  if (!tamanho) { fs.unlink(destino, () => {}); return null; }
  arquivos.set(id, { caminho: destino, mime: 'video/mp4', tamanho, ate: Date.now() + 15 * 60 * 1000 });
  return { id, tamanho };
}
async function baixarYoutubeV4(link) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-rodizio] link direto pulado, ja confirmado indisponivel: ' + link); return ''; }
  const contas = contasCookiesYt();
  if (!contas.length) return '';
  const id = crypto.randomBytes(12).toString('hex');
  const bin = await garantirYtDlpAtualizado();
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '-g', '-f', 'best[ext=mp4]/best', '--no-playlist', ...ARGS_RAPIDO_BR];
  const portas = contas.map((item, n) => ({ nome: item.alias, item, n: n + 1 }));
  portas.push({ nome: 'sem-cookies', item: null, n: portas.length + 1, soErroDeConta: true });
  let todasIndisponiveis = contas.length > 0;
  let viuErroDeConta = false;
  for (const porta of portas) {
    if (porta.soErroDeConta && !viuErroDeConta) {
      console.warn('[yt-rodizio] link direto sem cookies pulado: erro nao foi de conta');
      continue;
    }
    const cookies = porta.item ? arquivoCookiesYt(porta.item, id + '-c' + porta.n, 'link') : '';
    try {
      const r = await rodarYtdlpRodizio(bin,
        [...(cookies ? ['--cookies', cookies] : []), ...comum, link],
        'yt-link-rodizio-' + porta.nome, 90000);
      const url = String(r.stdout || '').trim().split('\n')[0];
      if (/^https?:\/\//.test(url)) return url;
      if (porta.item && !r.indisponivel) todasIndisponiveis = false;
      if (r.erroDeConta) viuErroDeConta = true;
    } finally {
      if (cookies) fs.unlink(cookies, () => {});
    }
  }
  if (todasIndisponiveis) indisponiveisYt.set(String(link || ''), Date.now());
  return '';
}
// Trecho e pequeno tambem entram no rodizio, dividindo o relogio que
// quem chamou deu entre as contas, pra nao estourar o teto da visao.
async function baixarTrechoYoutubeArquivoV4(link, segundos = 90, timeoutMs = 35000) {
  const contas = contasCookiesYt();
  if (!contas.length) return null;
  limparArquivos();
  const bin = await garantirYtDlpAtualizado();
  let ffmpeg = '';
  try { ffmpeg = require('ffmpeg-static') || ''; } catch { /* sem ffmpeg embutido */ }
  const inicio = Date.now();
  for (let n = 0; n < contas.length; n++) {
    const restante = timeoutMs - (Date.now() - inicio);
    if (restante < 5000) break;
    const id = crypto.randomBytes(12).toString('hex');
    const cookies = arquivoCookiesYt(contas[n], id, 'trecho');
    const destino = path.join(os.tmpdir(), 'cm-trecho-' + id + '.mp4');
    const orcamento = n === contas.length - 1 ? restante : Math.max(5000, Math.floor(restante / (contas.length - n)));
    let r;
    try {
      r = await rodarYtdlpRodizio(bin, ['--cookies', cookies, '--js-runtimes', 'node', '--remote-components', 'ejs:github',
        ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
        '-f', 'best[ext=mp4][height<=480]/best[ext=mp4]/best', '--no-playlist',
        '--download-sections', '*0-' + Math.max(10, Math.min(segundos, 90)),
        '--max-filesize', String(8 * 1024 * 1024), ...ARGS_RAPIDO_BR, '-o', destino, link],
        'yt-trecho-rodizio-' + contas[n].alias, Math.max(5000, orcamento));
    } finally {
      fs.unlink(cookies, () => {});
    }
    let tamanho = 0;
    try { tamanho = fs.statSync(destino).size; } catch { tamanho = 0; }
    if (r.ok && tamanho && tamanho <= 8 * 1024 * 1024) {
      const timer = setTimeout(() => fs.unlink(destino, () => {}), 2 * 60 * 1000);
      if (timer.unref) timer.unref();
      return { caminho: destino, tamanho };
    }
    fs.unlink(destino, () => {});
  }
  return null;
}
async function baixarYoutubePequenoArquivoV4(link, timeoutMs = 30000) {
  const contas = contasCookiesYt();
  if (!contas.length) return null;
  limparArquivos();
  const bin = await garantirYtDlpAtualizado();
  const inicio = Date.now();
  for (let n = 0; n < contas.length; n++) {
    const restante = timeoutMs - (Date.now() - inicio);
    if (restante < 5000) break;
    const id = crypto.randomBytes(12).toString('hex');
    const cookies = arquivoCookiesYt(contas[n], id, 'pequeno');
    const destino = path.join(os.tmpdir(), 'cm-pequeno-' + id + '.mp4');
    const orcamento = n === contas.length - 1 ? restante : Math.max(5000, Math.floor(restante / (contas.length - n)));
    try {
      await rodarYtdlpRodizio(bin, ['--cookies', cookies, '--js-runtimes', 'node', '--remote-components', 'ejs:github',
        '-f', 'best[ext=mp4][height<=480]/best[ext=mp4][height<=720]/best[ext=mp4]', '--no-playlist',
        '--max-filesize', String(30 * 1024 * 1024), ...ARGS_RAPIDO_BR, '-o', destino, link],
        'yt-pequeno-rodizio-' + contas[n].alias, Math.max(5000, orcamento));
    } finally {
      fs.unlink(cookies, () => {});
    }
    let tamanho = 0;
    try { tamanho = fs.statSync(destino).size; } catch { tamanho = 0; }
    if (tamanho) {
      const timer = setTimeout(() => fs.unlink(destino, () => {}), 2 * 60 * 1000);
      if (timer.unref) timer.unref();
      return { caminho: destino, tamanho };
    }
    fs.unlink(destino, () => {});
  }
  return null;
}
module.exports.baixarYoutubeAudioArquivo = baixarYoutubeAudioArquivoV4;
module.exports.baixarYoutubeArquivo = baixarYoutubeArquivoV4;
module.exports.baixarYoutube = baixarYoutubeV4;
module.exports.baixarTrechoYoutubeArquivo = baixarTrechoYoutubeArquivoV4;
module.exports.baixarYoutubePequenoArquivo = baixarYoutubePequenoArquivoV4;
module.exports.ultimoRodizioYt = () => ultimoRodizioYt;
module.exports.contasCookiesYt = () => contasCookiesYt().map((i) => i.alias);

// NOVO (24/12/2026, mesmo aprovado): contas em PARALELO por candidato.
// A prova ao vivo da V4 mostrou que socket-timeout 3 nao cortou a
// espera: cada tentativa indisponivel continuou levando ~9,5s (a espera
// mora na extracao, nao no socket), e 5 candidatos x 2 contas em fila
// deram 108s, acima do teto de 60-80s do grupo. Correcao, so
// acrescentando: as duas contas tentam o MESMO candidato ao mesmo
// tempo; a primeira que baixar vence e a outra e encerrada na hora.
// Candidato indisponivel passa a custar ~9,5s no total, nao 19s.
// Sem cookies continua so em erro de conta, depois das contas.
// Seletor reserva de audio (outro cliente, progressivo) continua
// sequencial e so quando o erro nao e indisponivel nem de conta.
const { spawn } = require('child_process');
function rodarYtdlpParalelo(bin, args, rotulo, timeoutMs) {
  const inicio = Date.now();
  let proc = null;
  let encerrado = false;
  const promessa = new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    try {
      proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ ok: false, indisponivel: false, erroDeConta: false, stdout: '', stderr: String(e && e.message || e), ms: Date.now() - inicio });
      return;
    }
    const relogio = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, timeoutMs);
    if (relogio.unref) relogio.unref();
    proc.stdout.on('data', (d) => { stdout = (stdout + d).slice(-65536); });
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-65536); });
    proc.on('error', (e) => {
      clearTimeout(relogio);
      resolve({ ok: false, indisponivel: false, erroDeConta: false, stdout, stderr: String(e && e.message || e), ms: Date.now() - inicio, encerrado });
    });
    proc.on('close', (code) => {
      clearTimeout(relogio);
      const err = code === 0 ? null : Object.assign(new Error('yt-dlp code ' + code), { code, killed: encerrado });
      const fim = String(stderr || '').split('\n').filter(Boolean).slice(-6).join(' | ').slice(0, 800);
      const indisponivel = !!err && !encerrado && ehIndisponivelYt(stderr);
      const erroDeConta = !!err && !encerrado && !indisponivel && ehErroDeContaYt(stderr);
      if (err && !encerrado) {
        logYtdlp(rotulo, err, stderr);
        ultimoErroAudioYt = { em: new Date().toISOString(), rotulo, code: code ?? null, killed: false, stderr: fim };
      }
      ultimoGeoYt = { em: new Date().toISOString(), rotulo, ok: !err, indisponivel, ms: Date.now() - inicio, stderr: err && !encerrado ? fim : '' };
      ultimoRodizioYt = { em: new Date().toISOString(), rotulo, ok: !err, indisponivel, erroDeConta, ms: Date.now() - inicio, stderr: err && !encerrado ? fim : '' };
      console.warn('[yt-rodizio-paralelo] ' + rotulo + ' ok=' + !err + ' indisponivel=' + indisponivel
        + ' erroDeConta=' + erroDeConta + ' encerrado=' + encerrado + ' ms=' + (Date.now() - inicio));
      resolve({ ok: !err, indisponivel, erroDeConta, stdout, stderr: fim, ms: Date.now() - inicio, encerrado });
    });
  });
  return {
    promessa,
    encerrar: () => { encerrado = true; try { if (proc) proc.kill('SIGKILL'); } catch {} },
  };
}
// Roda as portas ao mesmo tempo. verificar(resultado, porta) devolve o
// premio (caminho do arquivo ou url) ou null. Primeira porta com premio
// vence e encerra as outras; se nenhuma der premio, espera todas e
// devolve os resultados pra decisao (indisponivel, erro de conta).
async function tentarPortasParalelo(portas, montar, verificar) {
  const corridas = portas.map((porta) => {
    const m = montar(porta);
    const corrida = rodarYtdlpParalelo(m.bin, m.args, m.rotulo, m.timeoutMs);
    return { porta, corrida, premio: null, resultado: null };
  });
  return new Promise((resolve) => {
    let restantes = corridas.length;
    let resolvido = false;
    for (const c of corridas) {
      c.corrida.promessa.then((r) => {
        c.resultado = r;
        restantes -= 1;
        if (!resolvido) {
          let premio = null;
          try { premio = verificar(r, c.porta); } catch { premio = null; }
          if (premio) {
            resolvido = true;
            c.premio = premio;
            for (const outra of corridas) if (outra !== c) outra.corrida.encerrar();
            resolve({ vencedor: c, corridas });
            return;
          }
        }
        if (!resolvido && restantes === 0) {
          resolvido = true;
          resolve({ vencedor: null, corridas });
        }
      });
    }
    if (!corridas.length) resolve({ vencedor: null, corridas });
  });
}
function tamanhoDoArquivo(caminho) {
  try { return caminho ? fs.statSync(caminho).size : 0; } catch { return 0; }
}
function achadoPorPrefixo(prefixo) {
  try {
    return fs.readdirSync(os.tmpdir())
      .filter((f) => f.startsWith(prefixo) && !f.endsWith('.part'))
      .map((f) => path.join(os.tmpdir(), f))[0] || '';
  } catch { return ''; }
}
async function baixarYoutubeAudioArquivoV5(link) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-rodizio] audio pulado, ja confirmado indisponivel: ' + link); return null; }
  const contas = contasCookiesYt();
  if (!contas.length) return null;
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const bin = await garantirYtDlpAtualizado();
  const base = path.join(os.tmpdir(), 'cm-audio-' + id);
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '--no-playlist', '--no-progress', '--max-filesize', String(LIMITE_ARQUIVO), ...ARGS_RAPIDO_BR];
  const portas = contas.map((item, n) => ({ nome: item.alias, item, n: n + 1, prefixo: 'cm-audio-' + id + '-p' + (n + 1) + '.' }));
  for (const porta of portas) porta.cookies = arquivoCookiesYt(porta.item, id + '-c' + porta.n, 'audio');
  let destino = '';
  let resultados = [];
  try {
    const corrida = await tentarPortasParalelo(portas,
      (porta) => ({
        bin, timeoutMs: 15 * 60 * 1000, rotulo: 'yt-audio-rodizio-' + porta.nome,
        args: ['--cookies', porta.cookies, ...comum, '-f', 'bestaudio[ext=m4a]/bestaudio',
          '-o', path.join(os.tmpdir(), porta.prefixo + '%(ext)s'), link],
      }),
      (r, porta) => {
        const achado = achadoPorPrefixo(porta.prefixo);
        return r.ok && tamanhoDoArquivo(achado) ? achado : null;
      });
    resultados = corrida.corridas.map((c) => c.resultado).filter(Boolean);
    if (corrida.vencedor) {
      destino = corrida.vencedor.premio;
      ultimoOkAudioYt = { em: new Date().toISOString(), rotulo: 'yt-audio-rodizio-' + corrida.vencedor.porta.nome, bytes: tamanhoDoArquivo(destino), arquivo: path.basename(destino) };
      console.warn('[yt-rodizio-paralelo] audio ok porta=' + corrida.vencedor.porta.nome + ' bytes=' + tamanhoDoArquivo(destino));
      // Limpa o arquivo da conta perdedora quando ela encerrar.
      for (const c of corrida.corridas) {
        if (c !== corrida.vencedor) {
          c.corrida.promessa.then(() => { const sobra = achadoPorPrefixo(c.porta.prefixo); if (sobra) fs.unlink(sobra, () => {}); });
        }
      }
    } else {
      for (const porta of portas) { const sobra = achadoPorPrefixo(porta.prefixo); if (sobra) fs.unlink(sobra, () => {}); }
    }
  } finally {
    for (const porta of portas) fs.unlink(porta.cookies, () => {});
  }
  const todasIndisponiveis = resultados.length === contas.length && resultados.every((r) => r.indisponivel);
  const viuErroDeConta = resultados.some((r) => r.erroDeConta);
  // Reserva sem cookies: so erro de conta. Seletor reserva: so erro que
  // nao e indisponivel nem de conta, sequencial como na V4.
  if (!destino && viuErroDeConta) {
    const prefixo = 'cm-audio-' + id + '-sem.';
    const r = await rodarYtdlpRodizio(bin,
      [...comum, '-f', 'bestaudio[ext=m4a]/bestaudio', '-o', path.join(os.tmpdir(), prefixo + '%(ext)s'), link],
      'yt-audio-rodizio-sem-cookies', 15 * 60 * 1000);
    const achado = achadoPorPrefixo(prefixo);
    if (r.ok && tamanhoDoArquivo(achado)) destino = achado;
    else if (achado) fs.unlink(achado, () => {});
  } else if (!destino && !todasIndisponiveis) {
    let tentativas = 0;
    for (const item of contas) {
      if (destino) break;
      const cookies = arquivoCookiesYt(item, id + '-reserva', 'audio');
      const seletores = [
        { rotulo: 'yt-audio-rodizio-cliente-' + item.alias, timeoutMs: 5 * 60 * 1000, args: ['--cookies', cookies, ...comum, '--extractor-args', 'youtube:player_client=android_vr,web_safari,web', '-f', 'bestaudio[ext=m4a]/bestaudio/best[ext=mp4]/best'] },
        { rotulo: 'yt-audio-rodizio-progressivo-' + item.alias, timeoutMs: 10 * 60 * 1000, args: ['--cookies', cookies, ...comum, '-f', 'best[ext=mp4][height<=360]/best[ext=mp4]/best'] },
      ];
      try {
        for (const t of seletores) {
          if (destino) break;
          tentativas += 1;
          const prefixo = 'cm-audio-' + id + '-s' + tentativas + '.';
          const r = await rodarYtdlpRodizio(bin, [...t.args, '-o', path.join(os.tmpdir(), prefixo + '%(ext)s'), link], t.rotulo, t.timeoutMs);
          const achado = achadoPorPrefixo(prefixo);
          if (r.ok && tamanhoDoArquivo(achado)) destino = achado;
          else {
            if (achado) fs.unlink(achado, () => {});
            if (r.indisponivel || r.erroDeConta) break;
          }
        }
      } finally {
        fs.unlink(cookies, () => {});
      }
    }
  }
  if (!destino) {
    if (todasIndisponiveis) {
      indisponiveisYt.set(String(link || ''), Date.now());
      console.warn('[yt-rodizio-paralelo] audio indisponivel em todas as contas, marcado por 30 min: ' + link);
    }
    return null;
  }
  if (!/\.(m4a|mp3)$/i.test(destino)) {
    const m4a = base + '.m4a';
    if (await converterParaM4a(destino, m4a) && tamanhoDoArquivo(m4a)) {
      fs.unlink(destino, () => {});
      destino = m4a;
    }
  }
  const tamanho = tamanhoDoArquivo(destino);
  if (!tamanho) { fs.unlink(destino, () => {}); return null; }
  const mime = /\.mp3$/i.test(destino) ? 'audio/mpeg' : /\.webm$/i.test(destino) ? 'audio/webm' : 'audio/mp4';
  arquivos.set(id, { caminho: destino, mime, tamanho, ate: Date.now() + 15 * 60 * 1000 });
  return { id, tamanho };
}
async function baixarYoutubeArquivoV5(link) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-rodizio] video pulado, ja confirmado indisponivel: ' + link); return null; }
  const contas = contasCookiesYt();
  if (!contas.length) return null;
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const bin = await garantirYtDlpAtualizado();
  let ffmpeg = '';
  try { ffmpeg = require('ffmpeg-static') || ''; } catch { /* sem ffmpeg embutido */ }
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
    '-f', 'best[ext=mp4][height<=720]/best[ext=mp4]/best', '--no-playlist', '--no-progress',
    '--max-filesize', String(LIMITE_ARQUIVO), ...ARGS_RAPIDO_BR];
  const portas = contas.map((item, n) => ({
    nome: item.alias, item, n: n + 1,
    saida: path.join(os.tmpdir(), 'cm-video-' + id + '-p' + (n + 1) + '.mp4'),
  }));
  for (const porta of portas) porta.cookies = arquivoCookiesYt(porta.item, id + '-c' + porta.n, 'video');
  let destino = '';
  let resultados = [];
  try {
    const corrida = await tentarPortasParalelo(portas,
      (porta) => ({
        bin, timeoutMs: 15 * 60 * 1000, rotulo: 'yt-video-rodizio-' + porta.nome,
        args: ['--cookies', porta.cookies, ...comum, '-o', porta.saida, link],
      }),
      (r, porta) => (r.ok && tamanhoDoArquivo(porta.saida) ? porta.saida : null));
    resultados = corrida.corridas.map((c) => c.resultado).filter(Boolean);
    if (corrida.vencedor) {
      destino = corrida.vencedor.premio;
      console.warn('[yt-rodizio-paralelo] video ok porta=' + corrida.vencedor.porta.nome + ' bytes=' + tamanhoDoArquivo(destino));
      for (const c of corrida.corridas) {
        if (c !== corrida.vencedor) c.corrida.promessa.then(() => fs.unlink(c.porta.saida, () => {}));
      }
    } else {
      for (const porta of portas) fs.unlink(porta.saida, () => {});
    }
  } finally {
    for (const porta of portas) fs.unlink(porta.cookies, () => {});
  }
  const todasIndisponiveis = resultados.length === contas.length && resultados.every((r) => r.indisponivel);
  if (!destino && resultados.some((r) => r.erroDeConta)) {
    const saida = path.join(os.tmpdir(), 'cm-video-' + id + '-sem.mp4');
    const r = await rodarYtdlpRodizio(bin, [...comum, '-o', saida, link],
      'yt-video-rodizio-sem-cookies', 15 * 60 * 1000);
    if (r.ok && tamanhoDoArquivo(saida)) destino = saida;
    else fs.unlink(saida, () => {});
  }
  if (!destino) {
    if (todasIndisponiveis) {
      indisponiveisYt.set(String(link || ''), Date.now());
      console.warn('[yt-rodizio-paralelo] video indisponivel em todas as contas, marcado por 30 min: ' + link);
    }
    return null;
  }
  const tamanho = tamanhoDoArquivo(destino);
  if (!tamanho) { fs.unlink(destino, () => {}); return null; }
  arquivos.set(id, { caminho: destino, mime: 'video/mp4', tamanho, ate: Date.now() + 15 * 60 * 1000 });
  return { id, tamanho };
}
async function baixarYoutubeV5(link) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-rodizio] link direto pulado, ja confirmado indisponivel: ' + link); return ''; }
  const contas = contasCookiesYt();
  if (!contas.length) return '';
  const id = crypto.randomBytes(12).toString('hex');
  const bin = await garantirYtDlpAtualizado();
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '-g', '-f', 'best[ext=mp4]/best', '--no-playlist', ...ARGS_RAPIDO_BR];
  const portas = contas.map((item, n) => ({ nome: item.alias, item, n: n + 1 }));
  for (const porta of portas) porta.cookies = arquivoCookiesYt(porta.item, id + '-c' + porta.n, 'link');
  let url = '';
  let resultados = [];
  try {
    const corrida = await tentarPortasParalelo(portas,
      (porta) => ({
        bin, timeoutMs: 90000, rotulo: 'yt-link-rodizio-' + porta.nome,
        args: ['--cookies', porta.cookies, ...comum, link],
      }),
      (r) => {
        const achada = String(r.stdout || '').trim().split('\n')[0];
        return /^https?:\/\//.test(achada) ? achada : null;
      });
    resultados = corrida.corridas.map((c) => c.resultado).filter(Boolean);
    if (corrida.vencedor) url = corrida.vencedor.premio;
  } finally {
    for (const porta of portas) fs.unlink(porta.cookies, () => {});
  }
  if (!url && resultados.some((r) => r.erroDeConta)) {
    const r = await rodarYtdlpRodizio(bin, [...comum, link], 'yt-link-rodizio-sem-cookies', 90000);
    const achada = String(r.stdout || '').trim().split('\n')[0];
    if (/^https?:\/\//.test(achada)) url = achada;
  }
  if (!url && resultados.length === contas.length && resultados.every((r) => r.indisponivel)) {
    indisponiveisYt.set(String(link || ''), Date.now());
  }
  return url;
}
module.exports.baixarYoutubeAudioArquivo = baixarYoutubeAudioArquivoV5;
module.exports.baixarYoutubeArquivo = baixarYoutubeArquivoV5;
module.exports.baixarYoutube = baixarYoutubeV5;

// NOVO (24/12/2026, mesmo aprovado, correcao da prova): volta pro
// rodizio SEQUENCIAL da V4. A prova ao vivo do paralelo mostrou o
// contrario do esperado: no Render gratuito as duas contas ao mesmo
// tempo disputam o mesmo processador fraco e cada tentativa
// indisponivel subiu de ~9,5s para ~23,5s (Digobel: 130s no total).
// Sequencial era 108s. O corte de tempo de verdade entra no chat:
// filtro de restricao regional antes de tentar e orcamento de tempo
// da busca inteira. Nada foi apagado: V5 continua inteira acima, so
// deixa de ser a exportada.
module.exports.baixarYoutubeAudioArquivo = baixarYoutubeAudioArquivoV4;
module.exports.baixarYoutubeArquivo = baixarYoutubeArquivoV4;
module.exports.baixarYoutube = baixarYoutubeV4;

// NOVO (28/12/2026, aprovado pelo dono): reserva KnightBot pro audio.
// Prova: musica gospel brasileira voltava "Video unavailable" nas duas
// contas de cookies a partir do IP do Render (mesmo padrao da Digobel),
// e essa API de terceiro baixou justamente o video recusado, MP3 em
// ~10s, chave demo publica, sem cadastro. Limites reais: gratis ate
// 10 minutos por video e o arquivo dela expira em ~5 minutos, por isso
// a Casa baixa o MP3 pra ca na hora e serve pelo /midia-arquivo dela,
// igual ao audio do yt-dlp. E reserva, nao caminho unico: so entra
// quando o yt-dlp disser indisponivel nas duas contas. Nada apagado,
// itens download-youtube/download-youtube-2 intocados.
let ultimoKnightBot = null;
async function baixarAudioKnightBot(link, timeoutMs = 30000) {
  const inicio = Date.now();
  try {
    const api = 'https://knightbotapi.stream/api/download/ytaudio?apikey=knight&format=128kbps&url='
      + encodeURIComponent(String(link || ''));
    const r = await fetch(api, { signal: AbortSignal.timeout(timeoutMs) });
    const d = await r.json().catch(() => null);
    const dl = d && d.result && (d.result.download || d.result.dl_url || d.result.dl);
    if (!r.ok || !dl || !/^https:\/\//.test(dl)) {
      ultimoKnightBot = { em: new Date().toISOString(), ok: false, status: r.status, ms: Date.now() - inicio, erro: String((d && (d.message || d.error)) || 'sem link de download').slice(0, 160) };
      console.warn('[knightbot] falhou status=' + r.status + ' ms=' + ultimoKnightBot.ms);
      return null;
    }
    const rf = await fetch(dl, { signal: AbortSignal.timeout(timeoutMs) });
    if (!rf.ok) {
      ultimoKnightBot = { em: new Date().toISOString(), ok: false, status: rf.status, ms: Date.now() - inicio, erro: 'arquivo nao baixou' };
      return null;
    }
    const buf = Buffer.from(await rf.arrayBuffer());
    if (buf.length < 10000 || buf.length > 64 * 1024 * 1024) {
      ultimoKnightBot = { em: new Date().toISOString(), ok: false, status: rf.status, ms: Date.now() - inicio, erro: 'tamanho fora do esperado: ' + buf.length };
      return null;
    }
    limparArquivos();
    const id = crypto.randomBytes(12).toString('hex');
    const destino = path.join(os.tmpdir(), 'midia-' + id + '.mp3');
    fs.writeFileSync(destino, buf);
    arquivos.set(id, { caminho: destino, mime: 'audio/mpeg', tamanho: buf.length, ate: Date.now() + 15 * 60 * 1000 });
    ultimoKnightBot = { em: new Date().toISOString(), ok: true, status: 200, ms: Date.now() - inicio, bytes: buf.length, titulo: String(d.result.title || '').slice(0, 120) };
    console.warn('[knightbot] ok bytes=' + buf.length + ' ms=' + ultimoKnightBot.ms);
    return { id, tamanho: buf.length, titulo: d.result.title || '' };
  } catch (e) {
    ultimoKnightBot = { em: new Date().toISOString(), ok: false, status: 0, ms: Date.now() - inicio, erro: String((e && e.message) || e).slice(0, 160) };
    console.warn('[knightbot] erro ' + ultimoKnightBot.erro);
    return null;
  }
}
module.exports.baixarAudioKnightBot = baixarAudioKnightBot;
module.exports.ultimoKnightBot = () => ultimoKnightBot;

// NOVO (28/12/2026, aprovado pelo dono): diagnostico de clientes do
// yt-dlp (desenho do Claude, diag-yt.js) com as travas da casa:
// 1) uma rodada por vez (trava em memoria, segunda chamada recebe
//    "ocupado" e nao disputa o processador fraco do Render);
// 2) link validado e reconstruido so com o id do video;
// 3) prova real baixa no maximo 100 MB em 360p e o arquivo e APAGADO
//    logo depois de medir (nada fica no disco);
// 4) cookies so lidos dos itens download-youtube/-2, arquivos
//    temporarios apagados no fim, nenhum valor no resultado;
// 5) resultado fica guardado pra rota /v1/diag-yt-clientes mostrar o
//    andamento e o fim. Nada existente foi mexido: V2/V4/V5 e os
//    itens de cookie continuam intocados.
const CLIENTES_DIAG_YT = [['default', true], ['web_safari', true], ['mweb', true], ['tv', true],
  ['web_embedded', true], ['web_creator', true], ['android_vr', false], ['ios', false],
  ['android', false], ['tv_simply', false]];
const FORMATO_DIAG_YT = 'best[ext=mp4][vcodec^=avc1][height<=720]/bv*[vcodec^=avc1][height<=480]+ba[ext=m4a]';
let diagYtRodando = false;
let ultimoDiagYtClientes = null;
function rodarDiagYt(bin, args, timeoutMs) {
  const t = Date.now();
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, so, se) => {
      const erro = String(se || (err && err.message) || '').split('\n').filter((l) => /ERROR/.test(l)).pop()
        || (err ? String(err.message).split('\n')[0] : '');
      resolve({ ok: !err, segundos: ((Date.now() - t) / 1000).toFixed(1),
        saida: String(so || '').trim().slice(0, 200), erro: erro.slice(0, 160) });
    });
  });
}
async function diagnosticarYtClientes(linkBruto) {
  const m = String(linkBruto || '').match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (!m) return { ok: false, erro: 'link nao e um video do YouTube' };
  if (diagYtRodando) return { ok: false, ocupado: true, erro: 'diagnostico ja rodando, espera terminar' };
  diagYtRodando = true;
  const link = 'https://www.youtube.com/watch?v=' + m[1];
  const estado = { em: new Date().toISOString(), videoId: m[1], rodando: true, linhas: [], download: null, fim: null };
  ultimoDiagYtClientes = estado;
  const arquivosCookies = [];
  try {
    const bin = await garantirYtDlpAtualizado();
    const id = crypto.randomBytes(8).toString('hex');
    const portas = [{ nome: 'sem-cookies', arq: '' }];
    contasCookiesYt().forEach((item, i) => {
      const arq = arquivoCookiesYt(item, id + '-diag' + i, 'diag');
      arquivosCookies.push(arq);
      portas.push({ nome: 'conta' + (i + 1), arq });
    });
    const base = ['--js-runtimes', 'node', '--remote-components', 'ejs:github', '--no-playlist', '--socket-timeout', '10'];
    let vencedor = null;
    for (const p of portas) {
      for (const [cliente, aceita] of CLIENTES_DIAG_YT) {
        if (p.arq && !aceita) continue;
        const args = [...base, ...(p.arq ? ['--cookies', p.arq] : []),
          ...(cliente === 'default' ? [] : ['--extractor-args', 'youtube:player_client=' + cliente]),
          '-f', FORMATO_DIAG_YT];
        const r = await rodarDiagYt(bin, [...args, '--simulate', '--print', '%(format_id)s %(vcodec)s %(acodec)s', link], 45000);
        estado.linhas.push({ porta: p.nome, cliente, ok: r.ok, segundos: r.segundos, info: r.ok ? r.saida : r.erro });
        if (r.ok && !vencedor) vencedor = { porta: p.nome, cliente, args };
      }
    }
    if (vencedor) {
      const saida = path.join(os.tmpdir(), 'diag-yt-' + id + '.mp4');
      const formatoProva = 'best[ext=mp4][vcodec^=avc1][height<=360]/best[height<=360]/best[ext=mp4]';
      const argsProva = vencedor.args.slice(0, -2).concat(['-f', formatoProva]);
      const r = await rodarDiagYt(bin, [...argsProva, '--merge-output-format', 'mp4',
        '--max-filesize', String(100 * 1024 * 1024), '-o', saida, link], 180000);
      let bytes = 0;
      try { bytes = fs.statSync(saida).size; } catch { bytes = 0; }
      estado.download = { porta: vencedor.porta, cliente: vencedor.cliente, ok: r.ok && bytes > 0,
        segundos: r.segundos, bytes, erro: r.ok ? '' : r.erro, apagado: true };
      for (const f of [saida, saida + '.part', saida.replace(/\.mp4$/, '.m4a'), saida.replace(/\.mp4$/, '.webm')]) {
        fs.unlink(f, () => {});
      }
    }
  } catch (e) {
    estado.erro = String((e && e.message) || e).slice(0, 200);
  } finally {
    for (const f of arquivosCookies) fs.unlink(f, () => {});
    estado.rodando = false;
    estado.fim = new Date().toISOString();
    diagYtRodando = false;
  }
  return { ok: true, ...estado };
}
module.exports.diagnosticarYtClientes = diagnosticarYtClientes;
module.exports.ultimoDiagYtClientes = () => ultimoDiagYtClientes;

// NOVO (28/12/2026, aprovado pelo dono): diagnostico unico do
// Invidious saindo do Render. A instancia yt.chocolatemoo53.com
// entregou gospel/Digobel fora da Casa em H.264+AAC; falta provar
// de dentro do Render. Este diagnostico NAO entra no caminho do
// bot: uma rodada por vez, video H.264 ate 360p + audio AAC,
// download em pedacos paralelos com Range, juncao com ffmpeg em
// copia (sem converter), medicao de cada etapa e TODOS os
// arquivos temporarios apagados no fim. Primeiro sonda a porta
// direta (googlevideo) com um pedaco pequeno; a prova completa
// tenta a porta local=true (a instancia baixa por nos) e, se ela
// falhar e a direta tiver respondido, tenta a direta inteira.
// Nenhuma URL assinada, cookie ou chave vai no resultado.
const INVIDIOUS_DIAG_BASE = 'https://yt.chocolatemoo53.com';
let diagInvidiousRodando = false;
let ultimoDiagInvidious = null;

async function baixarPedacosParalelos(url, destino, tamanho, prazoFinal, concorrencia) {
  const pedaco = 1024 * 1024;
  const totalPedacos = Math.ceil(tamanho / pedaco);
  let proximo = 0;
  const fd = fs.openSync(destino, 'w');
  try {
    fs.ftruncateSync(fd, tamanho);
    async function trabalhador() {
      while (proximo < totalPedacos) {
        const indice = proximo++;
        const inicio = indice * pedaco;
        const fim = Math.min(tamanho - 1, inicio + pedaco - 1);
        let ultimoErro = null;
        for (let tentativa = 0; tentativa < 2; tentativa++) {
          const restante = prazoFinal - Date.now();
          if (restante <= 0) throw new Error('tempo esgotado no download em pedacos');
          try {
            const r = await fetch(url, {
              headers: { Range: 'bytes=' + inicio + '-' + fim, 'User-Agent': 'Mozilla/5.0' },
              signal: AbortSignal.timeout(restante),
            });
            if (r.status !== 206) throw new Error('status ' + r.status + ' no pedaco ' + indice);
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length !== fim - inicio + 1) {
              throw new Error('pedaco ' + indice + ' veio com ' + buf.length + ' bytes, esperado ' + (fim - inicio + 1));
            }
            fs.writeSync(fd, buf, 0, buf.length, inicio);
            ultimoErro = null;
            break;
          } catch (e) {
            ultimoErro = e;
            if (/status (400|401|403|404|410)/.test(String(e && e.message))) break;
          }
        }
        if (ultimoErro) throw ultimoErro;
      }
    }
    await Promise.all(Array.from({ length: Math.min(concorrencia, totalPedacos) }, () => trabalhador()));
  } finally {
    fs.closeSync(fd);
  }
  const gravado = fs.statSync(destino).size;
  if (gravado !== tamanho) throw new Error('arquivo gravado com ' + gravado + ' bytes, esperado ' + tamanho);
}

function escolherFormatosInvidious(dados) {
  const formatos = Array.isArray(dados && dados.adaptiveFormats) ? dados.adaptiveFormats : [];
  const altura = (f) => parseInt(String(f.qualityLabel || f.resolution || ''), 10) || 0;
  const video = formatos
    .filter((f) => /^video\/mp4/.test(String(f.type || '')) && /avc1|h264/i.test(String(f.type || '') + ' ' + String(f.encoding || '')) && altura(f) > 0 && altura(f) <= 360 && f.url && Number(f.clen) > 0)
    .sort((a, b) => altura(b) - altura(a) || Number(b.bitrate || 0) - Number(a.bitrate || 0))[0];
  const audio = formatos
    .filter((f) => /^audio\/mp4/.test(String(f.type || '')) && /mp4a|aac/i.test(String(f.type || '') + ' ' + String(f.encoding || '')) && f.url && Number(f.clen) > 0)
    .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0))[0];
  return { video, audio };
}

async function buscarMetadadosInvidious(videoId, local, prazoFinal) {
  const restante = prazoFinal - Date.now();
  if (restante <= 0) throw new Error('tempo esgotado antes dos metadados');
  const url = INVIDIOUS_DIAG_BASE + '/api/v1/videos/' + videoId + (local ? '?local=true' : '');
  const r = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(Math.min(restante, 20000)),
  });
  if (!r.ok) throw new Error('metadados status ' + r.status);
  return r.json();
}

async function sondarPortaInvidious(formato, prazoFinal) {
  const inicio = Date.now();
  try {
    const restante = prazoFinal - Date.now();
    const r = await fetch(formato.url, {
      headers: { Range: 'bytes=0-65535', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(Math.max(1000, Math.min(restante, 15000))),
    });
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, bytes: buf.length, ms: Date.now() - inicio, ok: r.status === 206 && buf.length > 0 };
  } catch (e) {
    return { status: 0, bytes: 0, ms: Date.now() - inicio, ok: false, erro: String((e && e.message) || e).slice(0, 160) };
  }
}

function rodarFfmpegDiag(args, timeoutMs) {
  let ffmpeg = 'ffmpeg';
  try { ffmpeg = require('ffmpeg-static') || ffmpeg; } catch { /* usa o ffmpeg do sistema, se tiver */ }
  return new Promise((resolve) => {
    execFile(ffmpeg, args, { timeout: Math.max(1000, timeoutMs), maxBuffer: 4 * 1024 * 1024 }, (err, so, se) => {
      resolve({ ok: !err, erro: err ? String(se || err.message).split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 300) : '', saida: String(se || so || '') });
    });
  });
}

async function baixarEMontarInvidious(formatos, arquivosTemp, prazoFinal) {
  const id = crypto.randomBytes(8).toString('hex');
  const arqVideo = path.join(os.tmpdir(), 'diag-invidious-' + id + '-video.mp4');
  const arqAudio = path.join(os.tmpdir(), 'diag-invidious-' + id + '-audio.m4a');
  const arqSaida = path.join(os.tmpdir(), 'diag-invidious-' + id + '-saida.mp4');
  arquivosTemp.push(arqVideo, arqAudio, arqSaida);
  const tDownload = Date.now();
  await Promise.all([
    baixarPedacosParalelos(formatos.video.url, arqVideo, Number(formatos.video.clen), prazoFinal, 4),
    baixarPedacosParalelos(formatos.audio.url, arqAudio, Number(formatos.audio.clen), prazoFinal, 4),
  ]);
  const downloadMs = Date.now() - tDownload;
  const tMux = Date.now();
  const mux = await rodarFfmpegDiag(['-y', '-i', arqVideo, '-i', arqAudio,
    '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', arqSaida],
    prazoFinal - Date.now());
  if (!mux.ok) throw new Error('ffmpeg nao juntou: ' + mux.erro);
  const muxMs = Date.now() - tMux;
  const bytes = fs.statSync(arqSaida).size;
  const sonda = await rodarFfmpegDiag(['-i', arqSaida], 15000);
  const texto = sonda.saida;
  const duracao = (texto.match(/Duration: ([0-9:.]+)/) || [])[1] || '';
  const codecVideo = /Video: h264/.test(texto) ? 'h264' : ((texto.match(/Video: ([a-z0-9]+)/i) || [])[1] || '');
  const codecAudio = /Audio: aac/.test(texto) ? 'aac' : ((texto.match(/Audio: ([a-z0-9]+)/i) || [])[1] || '');
  const resolucao = (texto.match(/Video:.*?(\d{3,4}x\d{3,4})/) || [])[1] || '';
  if (codecVideo !== 'h264' || codecAudio !== 'aac') {
    throw new Error('formato final inesperado: video=' + codecVideo + ' audio=' + codecAudio);
  }
  return { downloadMs, muxMs, bytes, duracao, codecVideo, codecAudio, resolucao };
}

async function diagnosticarInvidious(linkBruto) {
  const m = String(linkBruto || '').match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (!m) return { ok: false, erro: 'link nao e um video do YouTube' };
  if (diagInvidiousRodando) return { ok: false, ocupado: true, erro: 'diagnostico ja rodando, espera terminar' };
  diagInvidiousRodando = true;
  const videoId = m[1];
  const inicioTotal = Date.now();
  const prazoFinal = inicioTotal + 75000;
  const estado = {
    em: new Date().toISOString(), videoId, instancia: 'yt.chocolatemoo53.com',
    rodando: true, titulo: '', duracaoSegundos: 0, sondaDireta: null,
    tentativas: [], ok: false, apagado: false, fim: null, totalMs: 0,
  };
  ultimoDiagInvidious = estado;
  const arquivosTemp = [];
  try {
    const tMeta = Date.now();
    const dadosDiretos = await buscarMetadadosInvidious(videoId, false, prazoFinal);
    estado.titulo = String(dadosDiretos.title || '').slice(0, 120);
    estado.duracaoSegundos = Number(dadosDiretos.lengthSeconds || 0);
    const formatosDiretos = escolherFormatosInvidious(dadosDiretos);
    if (!formatosDiretos.video || !formatosDiretos.audio) throw new Error('sem formato H.264 ate 360p + AAC nos metadados');
    const totalDireto = Number(formatosDiretos.video.clen) + Number(formatosDiretos.audio.clen);
    if (totalDireto > 100 * 1024 * 1024) throw new Error('arquivo acima do teto de diagnostico de 100 MB');
    estado.formato = {
      qualidade: formatosDiretos.video.qualityLabel || formatosDiretos.video.resolution || '',
      videoBytes: Number(formatosDiretos.video.clen),
      audioBytes: Number(formatosDiretos.audio.clen),
      metadadosMs: Date.now() - tMeta,
    };
    const [sondaVideo, sondaAudio] = await Promise.all([
      sondarPortaInvidious(formatosDiretos.video, prazoFinal),
      sondarPortaInvidious(formatosDiretos.audio, prazoFinal),
    ]);
    estado.sondaDireta = { video: sondaVideo, audio: sondaAudio };

    const portas = ['local'];
    if (sondaVideo.ok && sondaAudio.ok) portas.push('direta');
    for (const porta of portas) {
      const tTentativa = Date.now();
      try {
        const dados = porta === 'local'
          ? await buscarMetadadosInvidious(videoId, true, prazoFinal)
          : dadosDiretos;
        const formatos = escolherFormatosInvidious(dados);
        if (!formatos.video || !formatos.audio) throw new Error('sem formato H.264 ate 360p + AAC');
        const total = Number(formatos.video.clen) + Number(formatos.audio.clen);
        if (total > 100 * 1024 * 1024) throw new Error('arquivo acima do teto de diagnostico de 100 MB');
        const montado = await baixarEMontarInvidious(formatos, arquivosTemp, prazoFinal);
        estado.tentativas.push({ porta, ok: true, ms: Date.now() - tTentativa, ...montado });
        estado.ok = true;
        estado.portaQueFuncionou = porta;
        break;
      } catch (e) {
        estado.tentativas.push({
          porta, ok: false, ms: Date.now() - tTentativa,
          erro: String((e && e.message) || e).slice(0, 240),
        });
      }
    }
  } catch (e) {
    estado.erro = String((e && e.message) || e).slice(0, 240);
  } finally {
    for (const f of arquivosTemp) {
      try { fs.unlinkSync(f); } catch { /* ja apagado ou nunca criado */ }
    }
    estado.apagado = arquivosTemp.every((f) => !fs.existsSync(f));
    estado.totalMs = Date.now() - inicioTotal;
    estado.dentroDoTeto = estado.totalMs <= 80000;
    estado.rodando = false;
    estado.fim = new Date().toISOString();
    diagInvidiousRodando = false;
  }
  return { ok: estado.ok, ...estado };
}
module.exports.diagnosticarInvidious = diagnosticarInvidious;
module.exports.ultimoDiagInvidious = () => ultimoDiagInvidious;

// NOVO (28/12/2026, mesmo diagnostico aprovado): a primeira
// rodada de dentro do Render tomou 403 ja nos metadados, em
// 245 ms, enquanto fora do Render a mesma instancia responde
// 200. Esta V2 separa bloqueio de endereco de bloqueio por
// cabecalho: sonda os metadados com cabecalhos completos de
// navegador nas portas local=true, direta e com campos, guarda
// status/tipo/trecho de cada uma e, se alguma entregar os
// formatos, faz a prova completa em pedacos paralelos +
// ffmpeg em copia, apagando tudo no fim. Se so a porta direta
// entregar metadados e o googlevideo recusar o Render, tenta
// reescrever o endereco do arquivo para a propria instancia
// (o mesmo desenho do local=true). Continua fora do caminho
// do bot, uma rodada por vez, sem URL assinada no resultado.
let diagInvidiousV2Rodando = false;
let ultimoDiagInvidiousV2 = null;
const CABECALHOS_NAVEGADOR_DIAG = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json,text/plain,*/*',
  'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
};

async function sondarMetadadosInvidiousV2(videoId, variante, prazoFinal) {
  const inicio = Date.now();
  const url = INVIDIOUS_DIAG_BASE + '/api/v1/videos/' + videoId + variante.sufixo;
  try {
    const restante = prazoFinal - Date.now();
    const r = await fetch(url, {
      headers: CABECALHOS_NAVEGADOR_DIAG,
      signal: AbortSignal.timeout(Math.max(1000, Math.min(restante, 20000))),
    });
    const texto = await r.text();
    let dados = null;
    try { dados = JSON.parse(texto); } catch { /* nao era JSON */ }
    const trecho = dados ? '' : texto.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    return {
      nome: variante.nome, status: r.status, ms: Date.now() - inicio,
      tipo: String(r.headers.get('content-type') || '').slice(0, 80),
      servidor: String(r.headers.get('server') || '').slice(0, 40),
      bytes: texto.length, trecho, dados,
    };
  } catch (e) {
    return {
      nome: variante.nome, status: 0, ms: Date.now() - inicio, tipo: '', servidor: '',
      bytes: 0, trecho: String((e && e.message) || e).slice(0, 160), dados: null,
    };
  }
}

function reescreverParaInstanciaInvidious(formato) {
  try {
    const u = new URL(formato.url);
    u.protocol = 'https:';
    u.hostname = 'yt.chocolatemoo53.com';
    u.pathname = '/videoplayback';
    return { ...formato, url: u.toString() };
  } catch {
    return formato;
  }
}

async function diagnosticarInvidiousV2(linkBruto) {
  const m = String(linkBruto || '').match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (!m) return { ok: false, erro: 'link nao e um video do YouTube' };
  if (diagInvidiousV2Rodando) return { ok: false, ocupado: true, erro: 'diagnostico ja rodando, espera terminar' };
  diagInvidiousV2Rodando = true;
  const videoId = m[1];
  const inicioTotal = Date.now();
  const prazoFinal = inicioTotal + 75000;
  const estado = {
    em: new Date().toISOString(), videoId, instancia: 'yt.chocolatemoo53.com',
    rodando: true, titulo: '', duracaoSegundos: 0, sondasMetadados: [],
    sondaDireta: null, tentativas: [], ok: false, apagado: false,
    fim: null, totalMs: 0,
  };
  ultimoDiagInvidiousV2 = estado;
  const arquivosTemp = [];
  try {
    const variantes = [
      { nome: 'api-local', sufixo: '?local=true', porta: 'local' },
      { nome: 'api-direta', sufixo: '', porta: 'direta' },
      { nome: 'api-campos', sufixo: '?fields=title,lengthSeconds,adaptiveFormats', porta: 'direta' },
    ];
    let candidato = null;
    for (const variante of variantes) {
      const sonda = await sondarMetadadosInvidiousV2(videoId, variante, prazoFinal);
      const { dados, ...registro } = sonda;
      estado.sondasMetadados.push(registro);
      if (!dados) continue;
      const formatos = escolherFormatosInvidious(dados);
      if (!formatos.video || !formatos.audio) continue;
      candidato = { variante, dados, formatos };
      break;
    }
    if (!candidato) throw new Error('nenhuma porta de metadados entregou formatos a partir do Render');
    estado.titulo = String(candidato.dados.title || '').slice(0, 120);
    estado.duracaoSegundos = Number(candidato.dados.lengthSeconds || 0);
    estado.formato = {
      qualidade: candidato.formatos.video.qualityLabel || candidato.formatos.video.resolution || '',
      videoBytes: Number(candidato.formatos.video.clen),
      audioBytes: Number(candidato.formatos.audio.clen),
      portaMetadados: candidato.variante.nome,
    };
    const total = Number(candidato.formatos.video.clen) + Number(candidato.formatos.audio.clen);
    if (total > 100 * 1024 * 1024) throw new Error('arquivo acima do teto de diagnostico de 100 MB');

    const tentativasPlanejadas = [];
    if (candidato.variante.porta === 'local') {
      tentativasPlanejadas.push({ porta: 'local', formatos: candidato.formatos });
    } else {
      const [sondaVideo, sondaAudio] = await Promise.all([
        sondarPortaInvidious(candidato.formatos.video, prazoFinal),
        sondarPortaInvidious(candidato.formatos.audio, prazoFinal),
      ]);
      estado.sondaDireta = { video: sondaVideo, audio: sondaAudio };
      if (sondaVideo.ok && sondaAudio.ok) {
        tentativasPlanejadas.push({ porta: 'direta', formatos: candidato.formatos });
      }
      tentativasPlanejadas.push({
        porta: 'local-reescrita',
        formatos: {
          video: reescreverParaInstanciaInvidious(candidato.formatos.video),
          audio: reescreverParaInstanciaInvidious(candidato.formatos.audio),
        },
      });
    }
    for (const planejada of tentativasPlanejadas) {
      const tTentativa = Date.now();
      try {
        const montado = await baixarEMontarInvidious(planejada.formatos, arquivosTemp, prazoFinal);
        estado.tentativas.push({ porta: planejada.porta, ok: true, ms: Date.now() - tTentativa, ...montado });
        estado.ok = true;
        estado.portaQueFuncionou = planejada.porta;
        break;
      } catch (e) {
        estado.tentativas.push({
          porta: planejada.porta, ok: false, ms: Date.now() - tTentativa,
          erro: String((e && e.message) || e).slice(0, 240),
        });
      }
    }
  } catch (e) {
    estado.erro = String((e && e.message) || e).slice(0, 240);
  } finally {
    for (const f of arquivosTemp) {
      try { fs.unlinkSync(f); } catch { /* ja apagado ou nunca criado */ }
    }
    estado.apagado = arquivosTemp.every((f) => !fs.existsSync(f));
    estado.totalMs = Date.now() - inicioTotal;
    estado.dentroDoTeto = estado.totalMs <= 80000;
    estado.rodando = false;
    estado.fim = new Date().toISOString();
    diagInvidiousV2Rodando = false;
  }
  return { ok: estado.ok, ...estado };
}
module.exports.diagnosticarInvidiousV2 = diagnosticarInvidiousV2;
module.exports.ultimoDiagInvidiousV2 = () => ultimoDiagInvidiousV2;

// NOVO (28/12/2026, aprovado pelo dono): reserva Apify pro VIDEO.
// Prova do dia: video brasileiro recusado pelo YouTube a partir do
// Render (22 clientes yt-dlp recusados, Invidious recusou o Render)
// baixou pelo Actor marielise.dev/youtube-video-downloader em 33s
// no total, MP4 H.264+AAC 360p, US$ 0,06, sem proxy residencial.
// Conta gratis: US$ 5/mes, sem cartao, renova sozinha e para quando
// acaba. Regras desta reserva, so acrescentando:
// 1) so entra DEPOIS dos cookies (quem chama decide a ordem);
// 2) proxy residencial DESLIGADO sempre (residentialProxyMode
//    "disabled" explicito: ele cobra US$ 0,05/MB e comeria o mes);
// 3) teto por execucao maxTotalChargeUsd (padrao US$ 0,20);
// 4) teto por mes por conta: antes de rodar, le o uso real do mes
//    em /v2/users/me/limits e pula a conta se ja passou do teto
//    (padrao US$ 4,50, margem antes dos US$ 5 gratis acabarem);
// 5) rodizio de contas pronto: itens apify, apify-2, apify-3...
//    nesta ordem; conta no teto ou recusando passa pra proxima,
//    dentro do prazo que quem chamou deu. Conta nova = cadastrar
//    o token como proximo alias, sem mexer no codigo;
// 6) arquivo baixa pra Casa em pedacos (nunca inteiro na memoria),
//    teto de tamanho, e serve pelo /midia-arquivo por 15 min,
//    igual ao video dos cookies. Audio continua KnightBot.
// Nenhum token vai pra log nem pro diagnostico.
const APIFY_ACTOR = 'marielise.dev~youtube-video-downloader';
const APIFY_TETO_EXECUCAO_USD = Math.max(0.01, Number(process.env.APIFY_TETO_EXECUCAO_USD) || 0.20);
const APIFY_TETO_MES_USD = Math.max(0.10, Number(process.env.APIFY_TETO_MES_USD) || 4.50);
const APIFY_LIMITE_ARQUIVO = 256 * 1024 * 1024;
let ultimoApify = null;

function contasApify() {
  return store.all()
    .filter((i) => /^apify(-\d+)?$/.test(i.alias) && i.enabled !== false && i.apiKey)
    .sort((a, b) => {
      const n = (x) => (x.alias === 'apify' ? 1 : parseInt(x.alias.slice(6), 10) || 99);
      return n(a) - n(b);
    });
}

async function usoMesApify(item, prazoFinal) {
  const restante = prazoFinal - Date.now();
  if (restante < 3000) return null;
  try {
    const r = await fetch('https://api.apify.com/v2/users/me/limits', {
      headers: { Authorization: 'Bearer ' + item.apiKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(Math.min(restante, 10000)),
    });
    if (!r.ok) return { erro: 'limits status ' + r.status };
    const d = await r.json().catch(() => null);
    const atual = d && d.data && d.data.current;
    if (!atual || !Number.isFinite(Number(atual.monthlyUsageUsd))) return null;
    return {
      usoMesUsd: Number(atual.monthlyUsageUsd),
      cicloFim: (d.data.monthlyUsageCycle && d.data.monthlyUsageCycle.endAt) || null,
    };
  } catch (e) {
    return { erro: String((e && e.message) || e).slice(0, 120) };
  }
}

async function baixarArquivoApifyParaCasa(urlArquivo, prazoFinal) {
  const restante = prazoFinal - Date.now();
  if (restante < 5000) throw new Error('sem tempo pra baixar o arquivo da reserva');
  const r = await fetch(urlArquivo, { signal: AbortSignal.timeout(restante) });
  if (!r.ok || !r.body) throw new Error('arquivo da reserva status ' + r.status);
  const declarado = Number(r.headers.get('content-length') || 0);
  if (declarado > APIFY_LIMITE_ARQUIVO) throw new Error('arquivo da reserva acima do teto de tamanho');
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const destino = path.join(os.tmpdir(), 'midia-' + id + '.mp4');
  const fd = fs.openSync(destino, 'w');
  let total = 0;
  try {
    for await (const pedaco of r.body) {
      total += pedaco.length;
      if (total > APIFY_LIMITE_ARQUIVO) throw new Error('arquivo da reserva acima do teto de tamanho');
      if (Date.now() > prazoFinal) throw new Error('tempo esgotado baixando o arquivo da reserva');
      fs.writeSync(fd, pedaco);
    }
  } catch (e) {
    try { fs.closeSync(fd); } catch { /* ja fechado */ }
    fs.unlink(destino, () => {});
    throw e;
  }
  fs.closeSync(fd);
  if (total < 10000) { fs.unlink(destino, () => {}); throw new Error('arquivo da reserva pequeno demais: ' + total); }
  arquivos.set(id, { caminho: destino, mime: 'video/mp4', tamanho: total, ate: Date.now() + 15 * 60 * 1000 });
  return { id, tamanho: total };
}

async function tentarContaApify(item, link, prazoFinal, qualidade) {
  const inicio = Date.now();
  const uso = await usoMesApify(item, prazoFinal);
  if (uso && Number.isFinite(uso.usoMesUsd) && uso.usoMesUsd >= APIFY_TETO_MES_USD) {
    return { ok: false, alias: item.alias, pulouTetoMes: true, usoMesUsd: uso.usoMesUsd, ms: Date.now() - inicio, erro: 'conta no teto do mes' };
  }
  // Reserva tempo pro download do arquivo depois que o Actor entrega.
  // Sem timeout de execucao no Actor: ele recusa timeout curto
  // ("increase Run options timeout to at least 300 seconds", prova
  // local de 28/12/2026). Quem controla a espera e a Casa, pelo
  // prazo de quem chamou; o teto de cobranca protege a cota.
  if (prazoFinal - Date.now() < 22000) {
    return { ok: false, alias: item.alias, ms: Date.now() - inicio, erro: 'sem tempo pra reserva tentar' };
  }
  const url = 'https://api.apify.com/v2/acts/' + APIFY_ACTOR + '/run-sync-get-dataset-items'
    + '?maxTotalChargeUsd=' + APIFY_TETO_EXECUCAO_USD.toFixed(2);
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + item.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      urls: [{ url: link }],
      quality: String(qualidade || '360'),
      format: 'default',
      residentialProxyMode: 'disabled',
    }),
    signal: AbortSignal.timeout(Math.max(10000, prazoFinal - Date.now() - 12000)),
  });
  const itens = await r.json().catch(() => null);
  const linha = Array.isArray(itens) ? itens[0] : null;
  const dl = linha && (linha.downloadUrl || linha.download_url || linha.url);
  if (!r.ok || !linha || linha.status === 'failed' || !dl || !/^https:\/\//.test(dl)) {
    const erro = String((linha && (linha.error || linha.errorCode)) || (itens && itens.error && itens.error.message) || ('status ' + r.status)).slice(0, 200);
    return { ok: false, alias: item.alias, status: r.status, ms: Date.now() - inicio, erro, usoMesUsd: uso && uso.usoMesUsd };
  }
  const arquivo = await baixarArquivoApifyParaCasa(dl, prazoFinal);
  return {
    ok: true, alias: item.alias, status: r.status, ms: Date.now() - inicio,
    arquivo, titulo: String(linha.title || '').slice(0, 120),
    duracaoSeg: Number(linha.durationSeconds || linha.duration || 0) || null,
    usoMesUsd: uso && uso.usoMesUsd, cicloFim: uso && uso.cicloFim,
  };
}

// Baixa video pela reserva Apify dentro do prazo dado (ms a partir de
// agora). Devolve { id, tamanho, titulo, alias } ou null. Uma conta
// por vez, na ordem apify, apify-2...; falha rapida ou teto do mes
// passa pra proxima conta se ainda houver tempo de verdade.
async function baixarVideoApify(link, timeoutMs = 45000, qualidade = '360') {
  const m = String(link || '').match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (!m) return null;
  const contas = contasApify();
  const inicio = Date.now();
  const prazoFinal = inicio + Math.max(15000, timeoutMs);
  const tentativas = [];
  if (!contas.length) {
    ultimoApify = { em: new Date().toISOString(), ok: false, ms: 0, erro: 'nenhuma conta Apify cadastrada (alias apify)', tentativas };
    return null;
  }
  for (const item of contas) {
    if (prazoFinal - Date.now() < 20000 && tentativas.length) break;
    try {
      const t = await tentarContaApify(item, 'https://www.youtube.com/watch?v=' + m[1], prazoFinal, qualidade);
      tentativas.push({ alias: t.alias, ok: t.ok, ms: t.ms, status: t.status || null, erro: t.erro || '', pulouTetoMes: !!t.pulouTetoMes, usoMesUsd: t.usoMesUsd ?? null });
      console.warn('[apify-video] conta=' + t.alias + ' ok=' + t.ok + ' ms=' + t.ms + (t.erro ? ' erro=' + t.erro : ''));
      if (t.ok) {
        ultimoApify = {
          em: new Date().toISOString(), ok: true, ms: Date.now() - inicio, alias: t.alias,
          bytes: t.arquivo.tamanho, titulo: t.titulo, duracaoSeg: t.duracaoSeg,
          usoMesUsd: t.usoMesUsd ?? null, cicloFim: t.cicloFim || null,
          tetoExecucaoUsd: APIFY_TETO_EXECUCAO_USD, tetoMesUsd: APIFY_TETO_MES_USD,
          proxyResidencial: 'desligado', tentativas,
        };
        return { id: t.arquivo.id, tamanho: t.arquivo.tamanho, titulo: t.titulo, alias: t.alias };
      }
      // Falha que queimou o prazo nao tenta outra conta no escuro.
      if (Date.now() - inicio > timeoutMs * 0.6) break;
    } catch (e) {
      const erro = String((e && e.message) || e).slice(0, 200);
      tentativas.push({ alias: item.alias, ok: false, ms: Date.now() - inicio, erro });
      console.warn('[apify-video] conta=' + item.alias + ' ok=false erro=' + erro);
      if (Date.now() - inicio > timeoutMs * 0.6) break;
    }
  }
  ultimoApify = {
    em: new Date().toISOString(), ok: false, ms: Date.now() - inicio,
    tetoExecucaoUsd: APIFY_TETO_EXECUCAO_USD, tetoMesUsd: APIFY_TETO_MES_USD,
    proxyResidencial: 'desligado', tentativas,
  };
  return null;
}
module.exports.baixarVideoApify = baixarVideoApify;
module.exports.contasApify = () => contasApify().map((i) => i.alias);
module.exports.ultimoApify = () => ultimoApify;

// NOVO (28/12/2026, pedido do dono): orcamento de tempo POR
// TENTATIVA com pulo automatico, pra uma tentativa lenta nao comer
// a espera inteira e falhar tudo sem aproveitar nenhuma. Prova que
// pediu isso: pelo caminho do bot, cookies gastaram ~38s em 3
// candidatos, a reserva Apify entrou cortada e foi abortada em
// 27,4s, total 137,9s. Agora cada etapa tem teto proprio e pula
// pra proxima dentro do teto do grupo (60-80s). So acrescentando:
// V4 e baixarVideoApify continuam inteiros acima.

// Cookies com prazo: conta 1 com teto proprio; "indisponivel" nela
// pula direto pra reserva (a conta 2 ja provou responder igual
// nesse caso, ~10s a toa); erro de conta tenta a conta 2 com o
// resto do prazo. Processo que estoura o teto e morto pelo
// execFile (timeout), nao fica rodando atras.
async function baixarYoutubeArquivoComPrazo(link, prazoMs = 18000) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-prazo] video pulado, ja confirmado indisponivel: ' + link); return null; }
  const contas = contasCookiesYt();
  if (!contas.length) return null;
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const bin = await garantirYtDlpAtualizado();
  let ffmpeg = '';
  try { ffmpeg = require('ffmpeg-static') || ''; } catch { /* sem ffmpeg embutido */ }
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
    '-f', 'best[ext=mp4][height<=720]/best[ext=mp4]/best', '--no-playlist', '--no-progress',
    '--max-filesize', String(LIMITE_ARQUIVO), ...ARGS_RAPIDO_BR];
  const inicio = Date.now();
  const prazoFinal = inicio + Math.max(8000, prazoMs);
  for (let n = 0; n < contas.length; n++) {
    const restante = prazoFinal - Date.now();
    if (restante < 6000) break;
    const item = contas[n];
    const cookies = arquivoCookiesYt(item, id + '-p' + (n + 1), 'video-prazo');
    const saida = path.join(os.tmpdir(), 'cm-video-' + id + '-p' + (n + 1) + '.mp4');
    try {
      const r = await rodarYtdlpRodizio(bin,
        [...(cookies ? ['--cookies', cookies] : []), ...comum, '-o', saida, link],
        'yt-video-prazo-' + item.alias, restante);
      let tamanho = 0;
      try { tamanho = fs.statSync(saida).size; } catch { tamanho = 0; }
      console.warn('[yt-prazo] conta=' + item.alias + ' ok=' + r.ok + ' indisponivel=' + r.indisponivel
        + ' erroDeConta=' + r.erroDeConta + ' ms=' + (Date.now() - inicio) + ' bytes=' + tamanho);
      if (r.ok && tamanho) {
        arquivos.set(id, { caminho: saida, mime: 'video/mp4', tamanho, ate: Date.now() + 15 * 60 * 1000 });
        return { id, tamanho };
      }
      fs.unlink(saida, () => {});
      if (r.indisponivel) return null; // conta 2 responde igual: pula pra reserva
      if (!r.erroDeConta) return null; // outro erro: nao queima a conta 2
    } finally {
      if (cookies) fs.unlink(cookies, () => {});
    }
  }
  return null;
}
module.exports.baixarYoutubeArquivoComPrazo = baixarYoutubeArquivoComPrazo;

// Apify com teto POR CONTA: conta que estoura o teto dela e cortada
// e a proxima entra se ainda houver tempo de verdade (>=22s, minimo
// que tentarContaApify exige). Falha rapida tambem passa pra
// proxima. O prazo total continua sendo quem chamou que manda.
async function baixarVideoApifyComTeto(link, timeoutMs = 45000, tetoContaMs = 38000, qualidade = '360') {
  const m = String(link || '').match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (!m) return null;
  const contas = contasApify();
  const inicio = Date.now();
  const prazoFinal = inicio + Math.max(15000, timeoutMs);
  const tentativas = [];
  if (!contas.length) {
    ultimoApify = { em: new Date().toISOString(), ok: false, ms: 0, erro: 'nenhuma conta Apify cadastrada (alias apify)', tentativas };
    return null;
  }
  for (const item of contas) {
    const restante = prazoFinal - Date.now();
    if (restante < 22000 && tentativas.length) break;
    const prazoConta = Math.min(prazoFinal, Date.now() + Math.max(22000, tetoContaMs));
    try {
      const t = await tentarContaApify(item, 'https://www.youtube.com/watch?v=' + m[1], prazoConta, qualidade);
      tentativas.push({ alias: t.alias, ok: t.ok, ms: t.ms, status: t.status || null, erro: t.erro || '', pulouTetoMes: !!t.pulouTetoMes, usoMesUsd: t.usoMesUsd ?? null });
      console.warn('[apify-video] conta=' + t.alias + ' ok=' + t.ok + ' ms=' + t.ms + (t.erro ? ' erro=' + t.erro : ''));
      if (t.ok) {
        ultimoApify = {
          em: new Date().toISOString(), ok: true, ms: Date.now() - inicio, alias: t.alias,
          bytes: t.arquivo.tamanho, titulo: t.titulo, duracaoSeg: t.duracaoSeg,
          usoMesUsd: t.usoMesUsd ?? null, cicloFim: t.cicloFim || null,
          tetoExecucaoUsd: APIFY_TETO_EXECUCAO_USD, tetoMesUsd: APIFY_TETO_MES_USD,
          tetoContaMs, proxyResidencial: 'desligado', tentativas,
        };
        return { id: t.arquivo.id, tamanho: t.arquivo.tamanho, titulo: t.titulo, alias: t.alias };
      }
    } catch (e) {
      const erro = String((e && e.message) || e).slice(0, 200);
      tentativas.push({ alias: item.alias, ok: false, ms: Date.now() - inicio, erro });
      console.warn('[apify-video] conta=' + item.alias + ' ok=false erro=' + erro);
    }
  }
  ultimoApify = {
    em: new Date().toISOString(), ok: false, ms: Date.now() - inicio,
    tetoExecucaoUsd: APIFY_TETO_EXECUCAO_USD, tetoMesUsd: APIFY_TETO_MES_USD,
    tetoContaMs, proxyResidencial: 'desligado', tentativas,
  };
  return null;
}
module.exports.baixarVideoApifyComTeto = baixarVideoApifyComTeto;

// NOVO (28/12/2026, aprovado pelo dono): conta Apify morta nao e
// tentada de novo. Prova do dia: o Apify desativou as 4 contas
// entre 16:43 e 16:52; no teste do dono no grupo, a fila pulou
// certo, mas gastou 12 chamadas inuteis (4 contas x 3 candidatos),
// todas 401 "User was not found or authentication token is not
// valid". Agora, so acrescentando (funcoes acima inteiras):
// 1) conta que responder 401 fica marcada morta NA MEMORIA e e
//    pulada nos proximos pedidos, sem gastar chamada nem tempo;
// 2) a marca guarda uma impressao do token (hash, nunca o valor):
//    se o dono cadastrar token novo no mesmo apelido, a impressao
//    muda e a conta volta a ser tentada sozinha, sem mexer em nada;
// 3) conta que voltar a entregar sai da marca na hora;
// 4) diagnostico mostra apelidos mortos e vivos, sem token nenhum.
// Audio KnightBot e cookies intocados.
const contasMortasApify = new Map();
function impressaoTokenApify(item) {
  return crypto.createHash('sha256').update(String(item && item.apiKey || '')).digest('hex').slice(0, 16);
}
function contaApifyMorta(item) {
  const marca = contasMortasApify.get(item.alias);
  if (!marca) return false;
  if (marca.impressao !== impressaoTokenApify(item)) {
    contasMortasApify.delete(item.alias);
    console.warn('[apify-video] conta=' + item.alias + ' token novo no mesmo apelido, marca de morta removida');
    return false;
  }
  return true;
}
function marcarContaApifyMorta(item, erro) {
  contasMortasApify.set(item.alias, {
    impressao: impressaoTokenApify(item),
    em: new Date().toISOString(),
    motivo: String(erro || '401').slice(0, 160),
  });
  console.warn('[apify-video] conta=' + item.alias + ' marcada morta (401), pulada nos proximos pedidos');
}
function eh401Apify(t) {
  if (!t) return false;
  if (Number(t.status) === 401) return true;
  return /authentication token is not valid|user was not found/i.test(String(t.erro || ''));
}
async function baixarVideoApifyV6(link, timeoutMs = 45000, tetoContaMs = null, qualidade = '360') {
  const m = String(link || '').match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (!m) return null;
  const todas = contasApify();
  const puladasMortas = todas.filter((i) => contaApifyMorta(i)).map((i) => i.alias);
  const contas = todas.filter((i) => !contaApifyMorta(i));
  const inicio = Date.now();
  const prazoFinal = inicio + Math.max(15000, timeoutMs);
  const tentativas = [];
  if (!todas.length) {
    ultimoApify = { em: new Date().toISOString(), ok: false, ms: 0, erro: 'nenhuma conta Apify cadastrada (alias apify)', tentativas, puladasMortas, versao: 'apify-conta-morta-2026-12-28' };
    return null;
  }
  if (!contas.length) {
    ultimoApify = {
      em: new Date().toISOString(), ok: false, ms: Date.now() - inicio,
      erro: 'todas as contas Apify marcadas mortas (401), nenhuma tentada',
      tentativas, puladasMortas, versao: 'apify-conta-morta-2026-12-28',
      tetoExecucaoUsd: APIFY_TETO_EXECUCAO_USD, tetoMesUsd: APIFY_TETO_MES_USD,
      proxyResidencial: 'desligado',
    };
    console.warn('[apify-video] todas as contas marcadas mortas, pulando reserva: ' + puladasMortas.join(','));
    return null;
  }
  for (const item of contas) {
    const restante = prazoFinal - Date.now();
    if (restante < 22000 && tentativas.length) break;
    const prazoConta = tetoContaMs
      ? Math.min(prazoFinal, Date.now() + Math.max(22000, tetoContaMs))
      : prazoFinal;
    try {
      const t = await tentarContaApify(item, 'https://www.youtube.com/watch?v=' + m[1], prazoConta, qualidade);
      tentativas.push({ alias: t.alias, ok: t.ok, ms: t.ms, status: t.status || null, erro: t.erro || '', pulouTetoMes: !!t.pulouTetoMes, usoMesUsd: t.usoMesUsd ?? null });
      console.warn('[apify-video] conta=' + t.alias + ' ok=' + t.ok + ' ms=' + t.ms + (t.erro ? ' erro=' + t.erro : ''));
      if (t.ok) {
        contasMortasApify.delete(item.alias);
        ultimoApify = {
          em: new Date().toISOString(), ok: true, ms: Date.now() - inicio, alias: t.alias,
          bytes: t.arquivo.tamanho, titulo: t.titulo, duracaoSeg: t.duracaoSeg,
          usoMesUsd: t.usoMesUsd ?? null, cicloFim: t.cicloFim || null,
          tetoExecucaoUsd: APIFY_TETO_EXECUCAO_USD, tetoMesUsd: APIFY_TETO_MES_USD,
          tetoContaMs, proxyResidencial: 'desligado', tentativas, puladasMortas,
          versao: 'apify-conta-morta-2026-12-28',
        };
        return { id: t.arquivo.id, tamanho: t.arquivo.tamanho, titulo: t.titulo, alias: t.alias };
      }
      if (eh401Apify(t)) marcarContaApifyMorta(item, t.erro);
      if (!tetoContaMs && Date.now() - inicio > timeoutMs * 0.6) break;
    } catch (e) {
      const erro = String((e && e.message) || e).slice(0, 200);
      tentativas.push({ alias: item.alias, ok: false, ms: Date.now() - inicio, erro });
      console.warn('[apify-video] conta=' + item.alias + ' ok=false erro=' + erro);
      if (!tetoContaMs && Date.now() - inicio > timeoutMs * 0.6) break;
    }
  }
  ultimoApify = {
    em: new Date().toISOString(), ok: false, ms: Date.now() - inicio,
    tetoExecucaoUsd: APIFY_TETO_EXECUCAO_USD, tetoMesUsd: APIFY_TETO_MES_USD,
    tetoContaMs, proxyResidencial: 'desligado', tentativas, puladasMortas,
    contasMortas: [...contasMortasApify.keys()],
    versao: 'apify-conta-morta-2026-12-28',
  };
  return null;
}
module.exports.baixarVideoApify = (link, timeoutMs, qualidade) => baixarVideoApifyV6(link, timeoutMs, null, qualidade);
module.exports.baixarVideoApifyComTeto = baixarVideoApifyV6;
module.exports.contasMortasApify = () => [...contasMortasApify.entries()].map(([alias, v]) => ({ alias, em: v.em, motivo: v.motivo }));
module.exports.contasVivasApify = () => contasApify().filter((i) => !contaApifyMorta(i)).map((i) => i.alias);

// NOVO (28/12/2026, aprovado pelo dono): o corte de 18s dos cookies
// nao pode matar download que ja esta andando. Prova do dia: video
// internacional falado falhou em 27,3s porque a etapa cookies foi
// cortada nos 18,5s com o download em andamento, e a reserva morta
// nao salvou. Agora, so acrescentando (funcao acima inteira):
// 1) indisponivel continua respondendo rapido (~10s) e pulando pra
//    reserva, igual antes;
// 2) aos 18s, uma vigia olha o arquivo: se ja tem bytes baixando
//    (>=256 KB no arquivo ou no .part), o prazo estende ate 60s
//    dentro do teto do grupo; se nao tem nada, corta nos 18s e
//    pula pra reserva, sem queimar a espera;
// 3) itens de cookie intocados, so lidos. Audio KnightBot intocado.
let ultimoPrazoYtV2 = null;
function tamanhoBaixandoYt(saida) {
  let maior = 0;
  for (const p of [saida, saida + '.part']) {
    try { maior = Math.max(maior, fs.statSync(p).size); } catch { /* ainda nao existe */ }
  }
  return maior;
}
function rodarYtdlpComVigia(bin, args, rotulo, saida, prazoMs, prazoEstendidoMs) {
  const { spawn } = require('child_process');
  const inicio = Date.now();
  return new Promise((resolve) => {
    const filho = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let estendeu = false;
    let cortou = false;
    let bytesAos18 = 0;
    filho.stdout.on('data', () => {});
    filho.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-4000); });
    const vigia = setInterval(() => {
      const decorrido = Date.now() - inicio;
      if (!estendeu && decorrido >= prazoMs) {
        bytesAos18 = tamanhoBaixandoYt(saida);
        if (bytesAos18 >= 256 * 1024) {
          estendeu = true;
          console.warn('[yt-prazo-v2] ' + rotulo + ' download andando (' + bytesAos18 + ' bytes), prazo estendido pra ' + prazoEstendidoMs + 'ms');
        } else {
          cortou = true;
          console.warn('[yt-prazo-v2] ' + rotulo + ' nada baixando aos ' + prazoMs + 'ms (' + bytesAos18 + ' bytes), cortando pra pular pra reserva');
          filho.kill('SIGKILL');
          clearInterval(vigia);
        }
      } else if (estendeu && decorrido >= prazoEstendidoMs) {
        cortou = true;
        console.warn('[yt-prazo-v2] ' + rotulo + ' estourou o prazo estendido de ' + prazoEstendidoMs + 'ms, cortando');
        filho.kill('SIGKILL');
        clearInterval(vigia);
      }
    }, 500);
    filho.on('error', (err) => {
      clearInterval(vigia);
      resolve({ ok: false, indisponivel: false, erroDeConta: false, stderr: String(err && err.message || err), estendeu, cortou, bytesAos18, ms: Date.now() - inicio });
    });
    filho.on('close', (code) => {
      clearInterval(vigia);
      const ok = code === 0 && !cortou;
      const indisponivel = !ok && ehIndisponivelYt(stderr);
      const erroDeConta = !ok && !indisponivel && ehErroDeContaYt(stderr);
      if (!ok) logYtdlp(rotulo, { code, killed: cortou }, stderr);
      console.warn('[yt-prazo-v2] ' + rotulo + ' ok=' + ok + ' indisponivel=' + indisponivel
        + ' erroDeConta=' + erroDeConta + ' estendeu=' + estendeu + ' cortou=' + cortou
        + ' bytesAos18=' + bytesAos18 + ' ms=' + (Date.now() - inicio));
      resolve({ ok, indisponivel, erroDeConta, stderr: stderr.slice(-800), estendeu, cortou, bytesAos18, ms: Date.now() - inicio });
    });
  });
}
async function baixarYoutubeArquivoComPrazoV2(link, prazoMs = 18000, prazoEstendidoMs = 60000) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-prazo-v2] video pulado, ja confirmado indisponivel: ' + link); return null; }
  const contas = contasCookiesYt();
  if (!contas.length) return null;
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const bin = await garantirYtDlpAtualizado();
  let ffmpeg = '';
  try { ffmpeg = require('ffmpeg-static') || ''; } catch { /* sem ffmpeg embutido */ }
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
    '-f', 'best[ext=mp4][height<=720]/best[ext=mp4]/best', '--no-playlist', '--no-progress',
    '--max-filesize', String(LIMITE_ARQUIVO), ...ARGS_RAPIDO_BR];
  const inicio = Date.now();
  for (let n = 0; n < contas.length; n++) {
    const item = contas[n];
    const cookies = arquivoCookiesYt(item, id + '-q' + (n + 1), 'video-prazo-v2');
    const saida = path.join(os.tmpdir(), 'cm-video-' + id + '-q' + (n + 1) + '.mp4');
    try {
      const r = await rodarYtdlpComVigia(bin,
        [...(cookies ? ['--cookies', cookies] : []), ...comum, '-o', saida, link],
        'yt-video-prazo-v2-' + item.alias, saida,
        Math.max(8000, prazoMs), Math.max(prazoMs, prazoEstendidoMs));
      let tamanho = 0;
      try { tamanho = fs.statSync(saida).size; } catch { tamanho = 0; }
      ultimoPrazoYtV2 = {
        em: new Date().toISOString(), alias: item.alias, ok: !!(r.ok && tamanho),
        indisponivel: r.indisponivel, erroDeConta: r.erroDeConta,
        estendeu: r.estendeu, cortou: r.cortou, bytesAos18: r.bytesAos18,
        bytes: tamanho, ms: Date.now() - inicio,
        tetos: { cookiesMs: prazoMs, estendidoMs: prazoEstendidoMs },
        versao: 'cookies-prazo-vigia-2026-12-28',
      };
      if (r.ok && tamanho) {
        arquivos.set(id, { caminho: saida, mime: 'video/mp4', tamanho, ate: Date.now() + 15 * 60 * 1000 });
        return { id, tamanho };
      }
      fs.unlink(saida, () => {});
      fs.unlink(saida + '.part', () => {});
      if (r.indisponivel) return null;
      if (!r.erroDeConta) return null;
    } finally {
      if (cookies) fs.unlink(cookies, () => {});
    }
  }
  return null;
}
module.exports.baixarYoutubeArquivoComPrazo = baixarYoutubeArquivoComPrazoV2;
module.exports.ultimoPrazoYtV2 = () => ultimoPrazoYtV2;

// NOVO (28/12/2026, ajuste da prova ao vivo da vigia): aos 18s o
// yt-dlp ainda pode estar na extracao, com arquivo zerado, e o
// download so comeca depois. Prova: Rick Astley cortado com
// bytesAos18=0 e o arquivo completou 11,8 MB aos 30,8s, descartado.
// Agora, so acrescentando (V2 inteira acima):
// 1) indisponivel continua saindo rapido sozinho (~9s provado no
//    brasileiro) e pulando pra reserva;
// 2) a vigia so corta aos 35s se nada tiver baixado (sobra ~40s
//    pra reserva dentro do teto de 78s);
// 3) download andando aos 35s estende ate 60s;
// 4) o corte mata o grupo inteiro do processo, pra filho nenhum
//    continuar escrevendo atras.
function rodarYtdlpComVigiaV3(bin, args, rotulo, saida, vigiaMs, prazoEstendidoMs) {
  const { spawn } = require('child_process');
  const inicio = Date.now();
  return new Promise((resolve) => {
    const filho = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stderr = '';
    let estendeu = false;
    let cortou = false;
    let bytesNaVigia = 0;
    const matarGrupo = () => {
      try { process.kill(-filho.pid, 'SIGKILL'); } catch { try { filho.kill('SIGKILL'); } catch { /* ja morreu */ } }
    };
    filho.stdout.on('data', () => {});
    filho.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-4000); });
    const vigia = setInterval(() => {
      const decorrido = Date.now() - inicio;
      if (!estendeu && decorrido >= vigiaMs) {
        bytesNaVigia = tamanhoBaixandoYt(saida);
        if (bytesNaVigia >= 256 * 1024) {
          estendeu = true;
          console.warn('[yt-prazo-v3] ' + rotulo + ' download andando (' + bytesNaVigia + ' bytes), prazo estendido pra ' + prazoEstendidoMs + 'ms');
        } else {
          cortou = true;
          console.warn('[yt-prazo-v3] ' + rotulo + ' nada baixando aos ' + vigiaMs + 'ms (' + bytesNaVigia + ' bytes), cortando pra pular pra reserva');
          matarGrupo();
          clearInterval(vigia);
        }
      } else if (estendeu && decorrido >= prazoEstendidoMs) {
        cortou = true;
        console.warn('[yt-prazo-v3] ' + rotulo + ' estourou o prazo estendido de ' + prazoEstendidoMs + 'ms, cortando');
        matarGrupo();
        clearInterval(vigia);
      }
    }, 500);
    filho.on('error', (err) => {
      clearInterval(vigia);
      resolve({ ok: false, indisponivel: false, erroDeConta: false, stderr: String(err && err.message || err), estendeu, cortou, bytesNaVigia, ms: Date.now() - inicio });
    });
    filho.on('close', (code) => {
      clearInterval(vigia);
      const ok = code === 0 && !cortou;
      const indisponivel = !ok && ehIndisponivelYt(stderr);
      const erroDeConta = !ok && !indisponivel && ehErroDeContaYt(stderr);
      if (!ok) logYtdlp(rotulo, { code, killed: cortou }, stderr);
      console.warn('[yt-prazo-v3] ' + rotulo + ' ok=' + ok + ' indisponivel=' + indisponivel
        + ' erroDeConta=' + erroDeConta + ' estendeu=' + estendeu + ' cortou=' + cortou
        + ' bytesNaVigia=' + bytesNaVigia + ' ms=' + (Date.now() - inicio));
      resolve({ ok, indisponivel, erroDeConta, stderr: stderr.slice(-800), estendeu, cortou, bytesNaVigia, ms: Date.now() - inicio });
    });
  });
}
async function baixarYoutubeArquivoComPrazoV3(link, prazoMs = 18000, prazoEstendidoMs = 60000) {
  if (marcadoIndisponivelYt(link)) { console.warn('[yt-prazo-v3] video pulado, ja confirmado indisponivel: ' + link); return null; }
  const contas = contasCookiesYt();
  if (!contas.length) return null;
  limparArquivos();
  const id = crypto.randomBytes(12).toString('hex');
  const bin = await garantirYtDlpAtualizado();
  let ffmpeg = '';
  try { ffmpeg = require('ffmpeg-static') || ''; } catch { /* sem ffmpeg embutido */ }
  const comum = ['--js-runtimes', 'node', '--remote-components', 'ejs:github',
    ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
    '-f', 'best[ext=mp4][height<=720]/best[ext=mp4]/best', '--no-playlist', '--no-progress',
    '--max-filesize', String(LIMITE_ARQUIVO), ...ARGS_RAPIDO_BR];
  const inicio = Date.now();
  const vigiaMs = Math.max(35000, prazoMs);
  for (let n = 0; n < contas.length; n++) {
    const item = contas[n];
    const cookies = arquivoCookiesYt(item, id + '-r' + (n + 1), 'video-prazo-v3');
    const saida = path.join(os.tmpdir(), 'cm-video-' + id + '-r' + (n + 1) + '.mp4');
    try {
      const r = await rodarYtdlpComVigiaV3(bin,
        [...(cookies ? ['--cookies', cookies] : []), ...comum, '-o', saida, link],
        'yt-video-prazo-v3-' + item.alias, saida,
        vigiaMs, Math.max(vigiaMs, prazoEstendidoMs));
      let tamanho = 0;
      try { tamanho = fs.statSync(saida).size; } catch { tamanho = 0; }
      ultimoPrazoYtV2 = {
        em: new Date().toISOString(), alias: item.alias, ok: !!(r.ok && tamanho),
        indisponivel: r.indisponivel, erroDeConta: r.erroDeConta,
        estendeu: r.estendeu, cortou: r.cortou, bytesNaVigia: r.bytesNaVigia,
        bytes: tamanho, ms: Date.now() - inicio,
        tetos: { vigiaMs, estendidoMs: prazoEstendidoMs },
        versao: 'cookies-prazo-vigia-v3-2026-12-28',
      };
      if (r.ok && tamanho) {
        arquivos.set(id, { caminho: saida, mime: 'video/mp4', tamanho, ate: Date.now() + 15 * 60 * 1000 });
        return { id, tamanho };
      }
      fs.unlink(saida, () => {});
      fs.unlink(saida + '.part', () => {});
      if (r.indisponivel) return null;
      if (!r.erroDeConta) return null;
    } finally {
      if (cookies) fs.unlink(cookies, () => {});
    }
  }
  return null;
}
module.exports.baixarYoutubeArquivoComPrazo = baixarYoutubeArquivoComPrazoV3;

// ALIVIO DE MEMORIA (NOVO 29/12/2026, aprovado pelo dono): a Casa
// passou dos 512 MB as 06:54 e reiniciou. O que entra aqui, so
// acrescentando, sem apagar nem mexer nos itens de cookie:
// 1) download que ainda carregava o arquivo INTEIRO na memoria
//    (KnightBot ate 64 MB, binario do yt-dlp) passa a gravar direto
//    no disco em pedacos, igual a reserva Apify ja fazia;
// 2) trabalho pesado (yt-dlp/ffmpeg/reserva baixando arquivo) roda
//    UM por vez, fila curta de espera, resto falha honesto — dois
//    filhos pesados juntos disputam os mesmos 512 MB;
// 3) vigia de memoria (lib/memoria.js) mede e guarda o pico.
// As funcoes anteriores continuam inteiras acima; as exportadas
// passam a ser estas versoes aliviadas.
const memoriaCasa = require('./memoria');
memoriaCasa.iniciarVigiaMemoria();

// Grava o corpo da resposta direto no disco, pedaco a pedaco, com
// teto de tamanho e prazo. Nunca segura o arquivo inteiro na memoria.
async function gravarRespostaEmPedacos(resposta, destino, tetoBytes, prazoFinal) {
  if (!resposta.body) throw new Error('resposta sem corpo pra baixar em pedacos');
  const declarado = Number(resposta.headers.get('content-length') || 0);
  if (declarado > tetoBytes) throw new Error('arquivo acima do teto de tamanho');
  const fd = fs.openSync(destino, 'w');
  let total = 0;
  try {
    for await (const pedaco of resposta.body) {
      total += pedaco.length;
      if (total > tetoBytes) throw new Error('arquivo acima do teto de tamanho');
      if (prazoFinal && Date.now() > prazoFinal) throw new Error('tempo esgotado baixando em pedacos');
      fs.writeSync(fd, pedaco);
    }
  } catch (e) {
    try { fs.closeSync(fd); } catch { /* ja fechado */ }
    fs.unlink(destino, () => {});
    throw e;
  }
  fs.closeSync(fd);
  return total;
}

// Binario do yt-dlp em pedacos: antes vinha inteiro pra memoria
// (arrayBuffer) na primeira vez e a cada atualizacao de 3 dias.
async function baixarBinarioYtDlpEmPedacos(destino) {
  const r = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
    { signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error('status ' + r.status);
  const total = await gravarRespostaEmPedacos(r, destino, 128 * 1024 * 1024, Date.now() + 120000);
  fs.chmodSync(destino, 0o755);
  return total;
}

const garantirYtDlpOriginalMemoria = garantirYtDlp;
let ytDlpProntoMemoria = null;
garantirYtDlp = async function garantirYtDlpEmPedacos() {
  const destino = path.join(os.tmpdir(), 'yt-dlp');
  if (fs.existsSync(destino)) return destino;
  if (!ytDlpProntoMemoria) {
    ytDlpProntoMemoria = baixarBinarioYtDlpEmPedacos(destino)
      .then(() => destino)
      .catch((e) => { ytDlpProntoMemoria = null; throw e; });
  }
  return ytDlpProntoMemoria;
};

const garantirYtDlpAtualizadoOriginalMemoria = garantirYtDlpAtualizado;
let ytDlpAtualizandoMemoria = null;
garantirYtDlpAtualizado = async function garantirYtDlpAtualizadoEmPedacos() {
  const bin = await garantirYtDlp();
  try {
    const idadeMs = Date.now() - fs.statSync(bin).mtimeMs;
    if (idadeMs > 3 * 24 * 60 * 60 * 1000) {
      if (!ytDlpAtualizandoMemoria) {
        ytDlpAtualizandoMemoria = (async () => {
          await baixarBinarioYtDlpEmPedacos(bin + '.novo');
          fs.renameSync(bin + '.novo', bin);
          console.warn('[yt-audio] yt-dlp atualizado em pedacos (binario tinha '
            + Math.round(idadeMs / 86400000) + ' dias)');
        })().catch((e) => console.warn('[yt-audio] nao atualizei o yt-dlp: '
          + String(e && e.message || e).slice(0, 160)))
          .finally(() => { ytDlpAtualizandoMemoria = null; });
      }
      await ytDlpAtualizandoMemoria;
    }
  } catch { /* sem conseguir conferir a idade, usa o binario que ja tem */ }
  return bin;
};

// KnightBot em pedacos: mesma reserva, mesmo teto de 64 MB e mesmo
// destino /midia-arquivo, so sem carregar o MP3 inteiro na memoria.
async function baixarAudioKnightBotV2(link, timeoutMs = 30000) {
  const inicio = Date.now();
  try {
    const api = 'https://knightbotapi.stream/api/download/ytaudio?apikey=knight&format=128kbps&url='
      + encodeURIComponent(String(link || ''));
    const r = await fetch(api, { signal: AbortSignal.timeout(timeoutMs) });
    const d = await r.json().catch(() => null);
    const dl = d && d.result && (d.result.download || d.result.dl_url || d.result.dl);
    if (!r.ok || !dl || !/^https:\/\//.test(dl)) {
      ultimoKnightBot = { em: new Date().toISOString(), ok: false, status: r.status, ms: Date.now() - inicio, erro: String((d && (d.message || d.error)) || 'sem link de download').slice(0, 160) };
      console.warn('[knightbot] falhou status=' + r.status + ' ms=' + ultimoKnightBot.ms);
      return null;
    }
    const prazoFinal = Date.now() + timeoutMs;
    const rf = await fetch(dl, { signal: AbortSignal.timeout(timeoutMs) });
    if (!rf.ok) {
      ultimoKnightBot = { em: new Date().toISOString(), ok: false, status: rf.status, ms: Date.now() - inicio, erro: 'arquivo nao baixou' };
      return null;
    }
    limparArquivos();
    const id = crypto.randomBytes(12).toString('hex');
    const destino = path.join(os.tmpdir(), 'midia-' + id + '.mp3');
    let tamanho = 0;
    try {
      tamanho = await gravarRespostaEmPedacos(rf, destino, 64 * 1024 * 1024, prazoFinal);
    } catch (e) {
      ultimoKnightBot = { em: new Date().toISOString(), ok: false, status: rf.status, ms: Date.now() - inicio, erro: String((e && e.message) || e).slice(0, 160) };
      return null;
    }
    if (tamanho < 10000) {
      fs.unlink(destino, () => {});
      ultimoKnightBot = { em: new Date().toISOString(), ok: false, status: rf.status, ms: Date.now() - inicio, erro: 'tamanho fora do esperado: ' + tamanho };
      return null;
    }
    arquivos.set(id, { caminho: destino, mime: 'audio/mpeg', tamanho, ate: Date.now() + 15 * 60 * 1000 });
    ultimoKnightBot = { em: new Date().toISOString(), ok: true, status: 200, ms: Date.now() - inicio, bytes: tamanho, titulo: String(d.result.title || '').slice(0, 120), emPedacos: true };
    console.warn('[knightbot] ok em pedacos bytes=' + tamanho + ' ms=' + ultimoKnightBot.ms);
    return { id, tamanho, titulo: d.result.title || '' };
  } catch (e) {
    ultimoKnightBot = { em: new Date().toISOString(), ok: false, status: 0, ms: Date.now() - inicio, erro: String((e && e.message) || e).slice(0, 160) };
    console.warn('[knightbot] erro ' + ultimoKnightBot.erro);
    return null;
  }
}

// Um pesado por vez: envolve as portas pesadas ja exportadas. Quem
// espera na fila curta e nao entra a tempo recebe null (falha
// honesta de quem chamou), nunca dois yt-dlp/ffmpeg juntos.
function umPesadoPorVez(nome, funcao, esperaMs) {
  return async function (...args) {
    const r = await memoriaCasa.executarPesadoUmPorVez(nome, () => funcao(...args), esperaMs);
    if (r && r.ocupado) return null;
    return r;
  };
}

module.exports.baixarAudioKnightBot = umPesadoPorVez('knightbot-audio', baixarAudioKnightBotV2, 20000);
module.exports.baixarYoutubeArquivo = umPesadoPorVez('yt-video-arquivo', module.exports.baixarYoutubeArquivo, 60000);
module.exports.baixarYoutubeAudioArquivo = umPesadoPorVez('yt-audio-arquivo', module.exports.baixarYoutubeAudioArquivo, 30000);
module.exports.baixarYoutubeArquivoComPrazo = umPesadoPorVez('yt-video-prazo', module.exports.baixarYoutubeArquivoComPrazo, 15000);
module.exports.baixarVideoApify = umPesadoPorVez('apify-video', module.exports.baixarVideoApify, 20000);
module.exports.baixarVideoApifyComTeto = umPesadoPorVez('apify-video-teto', module.exports.baixarVideoApifyComTeto, 15000);
module.exports.baixarTrechoYoutubeArquivo = umPesadoPorVez('yt-trecho', module.exports.baixarTrechoYoutubeArquivo, 15000);
module.exports.baixarTrechoYtdlpArquivo = umPesadoPorVez('link-trecho', module.exports.baixarTrechoYtdlpArquivo, 15000);
module.exports.baixarYoutubePequenoArquivo = umPesadoPorVez('yt-pequeno', module.exports.baixarYoutubePequenoArquivo, 15000);
module.exports.resumoMemoriaCasa = () => memoriaCasa.resumoMemoria({
  arquivosGuardados: arquivos.size,
});

// ALIVIO DE MEMORIA (29/12/2026): o link direto (-g) tambem roda
// yt-dlp, entao entra na mesma fila de um pesado por vez; ocupado,
// devolve vazio e quem chamou segue pras reservas de sempre.
module.exports.baixarYoutube = umPesadoPorVez('yt-link-direto', module.exports.baixarYoutube, 20000);
