'use strict';
// NOVO (20/12/2026): CARD DE JOGO pedido pelo dono. Perguntou jogos de
// futebol, a resposta é UMA imagem montada: escudo de um time de um lado,
// escudo do outro do outro lado, nome de cada time embaixo do escudo, "x"
// no meio e o horário do jogo. Nada de despejar escudo solto no grupo.
// PNG de verdade (WhatsApp não aceita SVG como foto), montado com sharp:
// fundo+textos em SVG, escudos baixados e compostos por cima.
// Se sharp não estiver instalado ou algo falhar, devolve null e o fluxo
// normal (texto) continua como antes.

let sharp = null;
try { sharp = require('sharp'); } catch { sharp = null; }

const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cortar = (s, n) => { s = String(s || '').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// ---------- extrair jogos dos formatos conhecidos (OpenLigaDB e ESPN) ----------
function extrairJogos(json) {
  const jogos = [];
  if (Array.isArray(json)) {
    // OpenLigaDB: [{ matchDateTimeUTC, leagueName, team1:{teamName,shortName,teamIconUrl}, team2:{...}, matchIsFinished, matchResults }]
    for (const m of json) {
      if (!m || !m.team1 || !m.team2) continue;
      const fim = Array.isArray(m.matchResults)
        ? m.matchResults.find((r) => /Endergebnis|final/i.test(r.resultName || '')) || m.matchResults[m.matchResults.length - 1]
        : null;
      jogos.push({
        casa: m.team1.shortName || m.team1.teamName,
        fora: m.team2.shortName || m.team2.teamName,
        iconeCasa: m.team1.teamIconUrl || '',
        iconeFora: m.team2.teamIconUrl || '',
        quando: m.matchDateTimeUTC || m.matchDateTime || null,
        placar: m.matchIsFinished && fim ? `${fim.pointsTeam1} x ${fim.pointsTeam2}` : null,
        liga: m.leagueName || '',
      });
    }
  } else if (json && Array.isArray(json.events)) {
    // ESPN: { leagues:[{name}], events:[{ date, competitions:[{ competitors:[{homeAway, team:{displayName,shortDisplayName,logo}, score}] }], status }] }
    const liga = (json.leagues && json.leagues[0] && json.leagues[0].name) || '';
    for (const ev of json.events) {
      const comp = ev && ev.competitions && ev.competitions[0];
      const cs = comp && Array.isArray(comp.competitors) ? comp.competitors : [];
      const casa = cs.find((c) => c.homeAway === 'home') || cs[0];
      const fora = cs.find((c) => c.homeAway === 'away') || cs[1];
      if (!casa || !fora || !casa.team || !fora.team) continue;
      const encerrado = ev.status && ev.status.type && ev.status.type.completed;
      jogos.push({
        casa: casa.team.shortDisplayName || casa.team.displayName,
        fora: fora.team.shortDisplayName || fora.team.displayName,
        iconeCasa: casa.team.logo || '',
        iconeFora: fora.team.logo || '',
        quando: ev.date || null,
        placar: encerrado ? `${casa.score ?? 0} x ${fora.score ?? 0}` : null,
        liga,
      });
    }
  }
  return jogos.filter((j) => j.casa && j.fora);
}

// ---------- escolher quais jogos mostrar: hoje > próximos > últimos ----------
function diaBahia(d) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bahia', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
function escolherJogos(jogos, limite = 4) {
  const comData = jogos.map((j) => ({ ...j, data: j.quando ? new Date(j.quando) : null }))
    .filter((j) => j.data && !isNaN(j.data));
  if (!comData.length) return { titulo: 'Jogos', jogos: jogos.slice(0, limite) };
  const hoje = diaBahia(new Date());
  const deHoje = comData.filter((j) => diaBahia(j.data) === hoje)
    .sort((a, b) => a.data - b.data);
  if (deHoje.length) return { titulo: 'Jogos de hoje', jogos: deHoje.slice(0, limite), total: deHoje.length };
  const futuros = comData.filter((j) => j.data > new Date()).sort((a, b) => a.data - b.data);
  if (futuros.length) return { titulo: 'Próximos jogos', jogos: futuros.slice(0, limite), total: futuros.length };
  const passados = comData.sort((a, b) => b.data - a.data);
  return { titulo: 'Últimos jogos', jogos: passados.slice(0, limite), total: passados.length };
}

function horaTexto(j) {
  if (j.placar) return j.placar;
  if (!j.data) return '';
  const hora = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Bahia', hour: '2-digit', minute: '2-digit', hour12: false }).format(j.data);
  const hoje = diaBahia(new Date()) === diaBahia(j.data);
  if (hoje) return hora;
  const dia = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Bahia', day: '2-digit', month: '2-digit' }).format(j.data);
  return `${dia} · ${hora}`;
}

// ---------- baixar escudo (svg/png/jpg) e deixar pronto pra compor ----------
async function baixarEscudo(url, tamanho) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'ChaveMestra/1.0' } });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 3 * 1024 * 1024) return null;
    const redondo = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${tamanho}" height="${tamanho}"><circle cx="${tamanho / 2}" cy="${tamanho / 2}" r="${tamanho / 2}" fill="#fff"/></svg>`);
    return await sharp(buf, { density: 300 })
      .resize(tamanho, tamanho, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .composite([{ input: redondo, blend: 'dest-in' }]) // escudo quadrado não vaza do círculo branco
      .png().toBuffer();
  } catch { return null; }
}

// ---------- montar o PNG do card ----------
async function montarCardPng(escolha) {
  if (!sharp || !escolha || !escolha.jogos.length) return null;
  const jogos = escolha.jogos;
  const L = 1080;
  const cab = 120;
  const linha = 300;
  const A = cab + jogos.length * linha + 30;
  const escudo = 170;
  const xCasa = 90, xFora = L - 90 - escudo;
  const centroCasa = xCasa + escudo / 2, centroFora = xFora + escudo / 2;

  let corpo = '';
  jogos.forEach((j, i) => {
    const y = cab + i * linha;
    corpo += `<rect x="40" y="${y + 10}" width="${L - 80}" height="${linha - 30}" rx="28" fill="#ffffff" opacity="0.08"/>`;
    corpo += `<circle cx="${centroCasa}" cy="${y + 105}" r="98" fill="#ffffff"/>`;
    corpo += `<circle cx="${centroFora}" cy="${y + 105}" r="98" fill="#ffffff"/>`;
    // iniciais atrás do escudo: se o escudo falhar, o círculo não fica vazio
    const iniciais = (nome) => esc(String(nome || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase());
    corpo += `<text x="${centroCasa}" y="${y + 128}" text-anchor="middle" font-size="64" font-weight="bold" fill="#0f2e2b">${iniciais(j.casa)}</text>`;
    corpo += `<text x="${centroFora}" y="${y + 128}" text-anchor="middle" font-size="64" font-weight="bold" fill="#0f2e2b">${iniciais(j.fora)}</text>`;
    // nome embaixo do escudo, sem cortar na borda: fonte menor se nome longo
    const nome = (texto, centro) => {
      const t = cortar(texto, 18);
      const fonte = t.length > 13 ? 30 : t.length > 10 ? 34 : 40;
      const x = Math.max(190, Math.min(L - 190, centro));
      return `<text x="${x}" y="${y + 245}" text-anchor="middle" font-size="${fonte}" font-weight="bold" fill="#ffffff">${esc(t)}</text>`;
    };
    corpo += nome(j.casa, centroCasa);
    corpo += nome(j.fora, centroFora);
    corpo += `<text x="${L / 2}" y="${y + 125}" text-anchor="middle" font-size="64" font-weight="bold" fill="#2dd4bf">x</text>`;
    const hora = horaTexto(j);
    if (hora) corpo += `<text x="${L / 2}" y="${y + 185}" text-anchor="middle" font-size="38" fill="#e2e8f0">${esc(hora)}</text>`;
    if (j.liga) corpo += `<text x="${L / 2}" y="${y + 40}" text-anchor="middle" font-size="26" fill="#94a3b8">${esc(cortar(j.liga, 44))}</text>`;
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${L}" height="${A}">
    <defs><linearGradient id="fundo" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0f2e2b"/><stop offset="1" stop-color="#0b1f1d"/>
    </linearGradient></defs>
    <rect width="${L}" height="${A}" fill="url(#fundo)"/>
    <text x="${L / 2}" y="78" text-anchor="middle" font-family="DejaVu Sans, Noto Sans, sans-serif" font-size="52" font-weight="bold" fill="#2dd4bf">⚽ ${esc(escolha.titulo)}</text>
    <g font-family="DejaVu Sans, Noto Sans, sans-serif">${corpo}</g>
  </svg>`;

  const base = await sharp(Buffer.from(svg)).png().toBuffer();
  const camadas = [];
  for (let i = 0; i < jogos.length; i++) {
    const y = cab + i * linha + 20;
    const [a, b] = await Promise.all([
      baixarEscudo(jogos[i].iconeCasa, escudo),
      baixarEscudo(jogos[i].iconeFora, escudo),
    ]);
    if (a) camadas.push({ input: a, left: xCasa, top: y });
    if (b) camadas.push({ input: b, left: xFora, top: y });
  }
  return sharp(base).composite(camadas).png().toBuffer();
}

// Texto curto que acompanha o card (mesma informação, sem link solto)
function textoJogos(escolha) {
  const linhas = escolha.jogos.map((j) => {
    const hora = horaTexto(j);
    return `⚽ ${j.casa} x ${j.fora}${hora ? ' — ' + hora : ''}`;
  });
  let t = `${escolha.titulo}:\n` + linhas.join('\n');
  if (escolha.total > escolha.jogos.length) t += `\n…e mais ${escolha.total - escolha.jogos.length} jogo(s).`;
  return t;
}

module.exports = { extrairJogos, escolherJogos, montarCardPng, textoJogos, temSharp: () => !!sharp };
