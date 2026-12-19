'use strict';
// Painel da Chave Mestra. A chave fica só na sessionStorage desta aba.
(function () {
  const $ = (id) => document.getElementById(id);
  let KEY = sessionStorage.getItem('cm_key') || '';

  // ---------- utilidades ----------
  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    kids.flat().forEach((c) => c && e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return e;
  }
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { t.hidden = true; }, 3200);
  }
  async function api(path, opt = {}) {
    const headers = { 'x-master-key': KEY };
    if (opt.body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(path, { method: opt.method || 'GET', headers, body: opt.body !== undefined ? JSON.stringify(opt.body) : undefined });
    let j = null;
    try { j = await r.json(); } catch { /* sem json */ }
    if (r.status === 401) { logout(); throw new Error('Chave Mestra inválida.'); }
    if (!r.ok) { const e = new Error((j && j.erro) || 'Erro ' + r.status); e.dados = j; throw e; }
    return j;
  }
  const busy = (btn, on, txt) => { btn.disabled = on; if (txt) btn.dataset.t = btn.dataset.t || btn.textContent; btn.textContent = on ? (txt || '...') : (btn.dataset.t || btn.textContent); };

  // ---------- login ----------
  function show(loggedIn) { $('login').hidden = loggedIn; $('app').hidden = !loggedIn; }
  function logout() { KEY = ''; sessionStorage.removeItem('cm_key'); show(false); }
  async function login() {
    const k = $('loginKey').value.trim();
    if (!k) return;
    KEY = k;
    $('loginMsg').textContent = '';
    try {
      await api('/admin/ping');
      sessionStorage.setItem('cm_key', k);
      $('loginKey').value = '';
      show(true);
      carregarTudo();
    } catch (e) { KEY = ''; $('loginMsg').textContent = e.message; $('loginMsg').className = 'msg bad'; }
  }
  $('loginBtn').onclick = login;
  $('loginKey').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });
  $('logoutBtn').onclick = logout;

  // ---------- abas ----------
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('.tab').forEach((s) => { s.hidden = s.id !== 'tab-' + b.dataset.tab; });
    if (b.dataset.tab === 'backup') carregarStats();
  });

  // ---------- itens ----------
  let off = 0; let total = 0; const LIM = 30; let buscaT;
  async function carregarItens(reset) {
    if (reset) { off = 0; $('lista').textContent = ''; }
    const q = encodeURIComponent($('busca').value.trim());
    const r = await api(`/admin/items?q=${q}&limit=${LIM}&offset=${off}`);
    total = r.total;
    r.itens.forEach((it) => $('lista').appendChild(cartao(it)));
    off += r.itens.length;
    $('contagem').textContent = `${total} item(ns)`;
    $('maisBtn').hidden = off >= total;
  }
  // bolinha de status: verde = funcionando, vermelha = desativado/falhou, amarela piscando = testando
  let testesAtivos = 0; const filaTestes = [];
  function testarStatus(it, dot) {
    if (!it.enabled) { dot.className = 'dot bad'; dot.title = 'Desativado'; return; }
    dot.className = 'dot checking'; dot.title = 'Testando...';
    const rodar = async () => {
      testesAtivos++;
      try {
        const r = await api('/admin/test/' + encodeURIComponent(it.alias), { method: 'POST' });
        dot.className = 'dot ' + (r.ok ? 'ok' : 'bad');
        dot.title = r.ok ? `Funcionando · status ${r.status} · ${r.ms} ms` : `Não respondeu · status ${r.status}`;
      } catch (e) { dot.className = 'dot bad'; dot.title = 'Não respondeu · ' + e.message; }
      testesAtivos--;
      const prox = filaTestes.shift(); if (prox) prox();
    };
    if (testesAtivos < 5) rodar(); else filaTestes.push(rodar);
  }
  function cartao(it) {
    const res = el('div', { class: 'test' });
    const dot = el('span', { class: 'dot checking', title: 'Testando...' });
    const card = el('div', { class: 'item' + (it.enabled ? '' : ' off') },
      el('div', { class: 'head' },
        dot,
        el('strong', { text: it.alias }),
        el('span', { class: 'badge ia', text: it.type }),
        el('span', { class: 'badge', text: it.format }),
        it.group ? el('span', { class: 'badge', text: 'grupo: ' + it.group }) : null,
        it.source === 'env' ? el('span', { class: 'badge env', text: 'variável' }) : null,
        it.keyError ? el('span', { class: 'badge env', text: 'chave ilegível' }) : null),
      el('div', { class: 'url', text: it.baseUrl }),
      el('div', { class: 'url', text: [it.model && 'modelo: ' + it.model, it.keyHint && 'chave ' + it.keyHint, it.description].filter(Boolean).join(' · ') }),
      el('div', { class: 'acts' },
        el('button', { class: 'small', text: 'Testar conexão', onclick: async (ev) => {
          const b = ev.target; b.disabled = true; res.textContent = 'Testando...'; res.className = 'test';
          try {
            const r = await api('/admin/test/' + encodeURIComponent(it.alias), { method: 'POST' });
            dot.className = 'dot ' + (r.ok ? 'ok' : 'bad');
            dot.title = r.ok ? `Funcionando · status ${r.status} · ${r.ms} ms` : `Não respondeu · status ${r.status}`;
            res.className = 'test ' + (r.ok ? 'ok' : 'bad');
            res.textContent = `${r.ok ? '✓ Respondeu' : '✗ Falhou'} · status ${r.status} · ${r.ms} ms${r.ok ? '' : ' · ' + r.detalhe}`;
          } catch (e) { res.className = 'test bad'; res.textContent = '✗ ' + e.message; }
          b.disabled = false;
        } }),
        it.source === 'env' ? null : el('button', { class: 'small', text: 'Editar', onclick: () => abrirForm(it) }),
        it.source === 'env' ? null : el('button', { class: 'small danger', text: 'Excluir', onclick: async () => {
          if (!confirm(`Excluir "${it.alias}"?`)) return;
          try { await api('/admin/items/' + encodeURIComponent(it.alias), { method: 'DELETE' }); toast('Excluído'); carregarItens(true); carregarStats(); } catch (e) { toast(e.message); }
        } })),
      res);
    testarStatus(it, dot);
    return card;
  }
  $('busca').addEventListener('input', () => { clearTimeout(buscaT); buscaT = setTimeout(() => carregarItens(true).catch((e) => toast(e.message)), 300); });
  $('maisBtn').onclick = () => carregarItens(false).catch((e) => toast(e.message));

  // ---------- formulário de edição ----------
  const F = { alias: $('fAlias'), type: $('fType'), format: $('fFormat'), url: $('fUrl'), key: $('fKey'), auth: $('fAuth'), authName: $('fAuthName'), model: $('fModel'), group: $('fGroup'), desc: $('fDesc'), enabled: $('fEnabled') };
  let editando = false;
  function abrirForm(it) {
    editando = !!it; $('fMsg').textContent = '';
    $('dlgTitulo').textContent = it ? 'Editar ' + it.alias : 'Novo item';
    F.alias.value = it ? it.alias : ''; F.alias.readOnly = !!it;
    F.type.value = it ? it.type : 'ia_texto'; F.format.value = it ? it.format : 'openai';
    F.url.value = it ? it.baseUrl : ''; F.key.value = '';
    F.auth.value = it ? it.authType : 'bearer'; F.authName.value = it ? it.authName : '';
    F.model.value = it ? it.model : ''; F.group.value = it ? it.group : '';
    F.desc.value = it ? it.description : ''; F.enabled.checked = it ? it.enabled : true;
    $('dlg').showModal();
  }
  $('novoBtn').onclick = () => abrirForm(null);
  $('fCancelar').onclick = () => $('dlg').close();
  $('fSalvar').onclick = async () => {
    const alias = F.alias.value.trim();
    if (!alias) { $('fMsg').textContent = 'Informe o apelido.'; $('fMsg').className = 'msg bad'; return; }
    const body = { type: F.type.value, format: F.format.value, baseUrl: F.url.value.trim(), authType: F.auth.value, authName: F.authName.value.trim(), model: F.model.value.trim(), group: F.group.value.trim(), description: F.desc.value.trim(), enabled: F.enabled.checked };
    if (F.key.value.trim()) body.apiKey = F.key.value.trim();
    try {
      await api('/admin/items/' + encodeURIComponent(alias), { method: 'PUT', body });
      $('dlg').close(); toast('Salvo ✓'); carregarItens(true); carregarStats();
    } catch (e) { $('fMsg').textContent = e.message; $('fMsg').className = 'msg bad'; }
  };

  // ---------- auto-cadastro ----------
  let pendente = null; // guarda a sugestão + chave só até o próximo clique
  function mostrarAuto(r, chave) {
    const box = $('autoRes'); box.textContent = '';
    const cor = r.ok ? 'ok' : 'bad';
    const card = el('div', { class: 'card' },
      el('h2', { class: cor, text: r.ok ? (r.salvo ? '✓ Cadastrado' : r.duplicado ? '• Já existia' : '✓ Funcionou (não salvo)') : '✗ Não consegui confirmar' }));
    if (r.motivo) card.appendChild(el('p', { text: r.motivo }));
    if (r.nota) card.appendChild(el('p', { class: 'warn', text: r.nota }));
    if (r.sugestao) {
      const s = r.sugestao;
      card.appendChild(el('p', { class: 'muted', text: `Apelido: ${r.item ? r.item.alias : s.alias} · tipo: ${s.type} · formato: ${s.format} · chave via: ${s.authType}${s.authName ? ' (' + s.authName + ')' : ''}${s.model ? ' · modelo: ' + s.model : ''}` }));
    }
    if (r.teste) card.appendChild(el('p', { class: 'muted', text: `Teste: status ${r.teste.status} em ${r.teste.ms} ms` }));
    if (r.modelos && r.modelos.length) card.appendChild(el('p', { class: 'muted small-text', text: 'Modelos vistos: ' + r.modelos.slice(0, 12).join(', ') }));
    card.appendChild(el('pre', { class: 'log', text: (r.passos || []).join('\n') || '(sem passos)' }));
    if (r.amostra) card.appendChild(el('pre', { class: 'log', text: 'Amostra da resposta:\n' + r.amostra }));
    if (!r.ok && r.sugestao) {
      pendente = { sug: r.sugestao, chave };
      card.appendChild(el('button', { class: 'ghost', text: 'Salvar mesmo assim', onclick: async () => {
        try {
          await api('/admin/items/' + encodeURIComponent(pendente.sug.alias), { method: 'PUT', body: { ...pendente.sug, apiKey: pendente.chave } });
          pendente = null; toast('Salvo ✓'); carregarItens(true); carregarStats();
        } catch (e) { toast(e.message); }
      } }));
    }
    box.appendChild(card);
  }
  $('autoBtn').onclick = async () => {
    const url = $('autoUrl').value.trim(); const chave = $('autoKey').value.trim();
    if (!url) { toast('Cole a URL.'); return; }
    busy($('autoBtn'), true, 'Analisando...');
    $('autoRes').textContent = '';
    try {
      const r = await api('/admin/detect', { method: 'POST', body: { url, apiKey: chave, hint: $('autoHint').value, alias: $('autoAlias').value.trim(), group: $('autoGrupo').value.trim(), salvar: !$('autoSo').checked } });
      mostrarAuto(r, chave);
      if (r.salvo) { $('autoUrl').value = ''; $('autoKey').value = ''; $('autoAlias').value = ''; carregarItens(true); carregarStats(); }
    } catch (e) { $('autoRes').appendChild(el('div', { class: 'card bad', text: e.message })); }
    busy($('autoBtn'), false);
  };

  // ---------- em massa ----------
  $('massaBtn').onclick = async () => {
    const linhas = $('massaTxt').value.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    if (!linhas.length) { toast('Cole as linhas primeiro.'); return; }
    busy($('massaBtn'), true, 'Processando...');
    const box = $('massaRes'); box.textContent = '';
    const lista = el('div', { class: 'card' }); box.appendChild(lista);
    let feitos = 0; let salvos = 0; let falhas = 0; let dups = 0;
    for (let i = 0; i < linhas.length; i += 5) {
      const lote = linhas.slice(i, i + 5);
      try {
        const r = await api('/admin/bulk', { method: 'POST', body: { texto: lote.join('\n'), grupo: $('massaGrupo').value.trim(), hint: $('massaHint').value } });
        r.resultados.forEach((x) => {
          if (x.salvo) salvos++; else if (x.duplicado) dups++; else falhas++;
          const cls = x.salvo ? 'ok' : x.duplicado ? 'warn' : 'bad';
          const txt = x.salvo ? `✓ ${x.alias} (${x.tipo})` : x.duplicado ? `• já existe (${x.duplicado})` : `✗ ${x.motivo || 'falhou'}`;
          lista.appendChild(el('div', { class: 'test ' + cls, text: `${txt} — ${x.linha}` }));
        });
      } catch (e) { falhas += lote.length; lista.appendChild(el('div', { class: 'test bad', text: '✗ Lote falhou: ' + e.message })); }
      feitos += lote.length;
      $('massaProg').textContent = `${feitos}/${linhas.length} · salvos ${salvos} · duplicados ${dups} · falhas ${falhas}`;
    }
    busy($('massaBtn'), false);
    carregarItens(true); carregarStats();
  };

  // ---------- chat profissional ----------
  const CHAT = { chave: 'cm_chat_v1', max: 60, passos: 4 };
  const BOAS_VINDAS = 'Oi! 👋 Sou o assistente da **Chave Mestra**. Posso mostrar **fotos**, tocar **áudio e vídeo** e consultar as APIs cadastradas (clima, CEP, câmbio... o que estiver no registro). Toque numa sugestão ou escreva o que precisa.';
  let msgs = []; // histórico: { r:'u'|'a', t:texto, m:[{tipo,url,nome}], ts }
  let registro = { t: 0, itens: [] };
  let ocupado = false;

  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const rolar = () => { const l = $('chatLog'); l.scrollTop = l.scrollHeight; };

  // ---------- histórico salvo no aparelho ----------
  function carregarHist() {
    try {
      const j = JSON.parse(localStorage.getItem(CHAT.chave) || '[]');
      msgs = Array.isArray(j) ? j.filter((m) => m && (m.r === 'u' || m.r === 'a') && typeof m.t === 'string') : [];
    } catch { msgs = []; }
  }
  function salvarHist() {
    // mídia temporária (blob:) ou gigante não vai pro histórico
    const leve = (m) => (m.m || []).filter((x) => x.url && !x.url.startsWith('blob:') && x.url.length < 200000);
    const lista = msgs.slice(-CHAT.max).map((m) => ({ ...m, m: leve(m) }));
    try { localStorage.setItem(CHAT.chave, JSON.stringify(lista)); } catch {
      try { localStorage.setItem(CHAT.chave, JSON.stringify(lista.map((m) => ({ ...m, m: [] })))); } catch { /* sem espaço: segue sem salvar */ }
    }
  }

  // ---------- URLs e tipos de mídia ----------
  function urlSegura(u, permitirData) {
    try {
      const s = String(u).trim();
      const x = new URL(s);
      if (x.protocol === 'http:' || x.protocol === 'https:') return x.href;
      if (permitirData && x.protocol === 'data:' && /^data:image\/(png|jpe?g|gif|webp|svg\+xml)[;,]/i.test(s)) return s;
    } catch { /* inválida */ }
    return null;
  }
  const RX_IMG = /\.(jpe?g|png|gif|webp|avif|svg|bmp)$/i;
  const RX_AUD = /\.(mp3|ogg|oga|wav|m4a|aac|opus|flac)$/i;
  const RX_VID = /\.(mp4|webm|mov|m4v|ogv)$/i;
  function tipoPorUrl(u) {
    let p = '';
    try { p = new URL(u).pathname; } catch { return null; }
    if (RX_IMG.test(p)) return 'imagem';
    if (RX_AUD.test(p)) return 'audio';
    if (RX_VID.test(p)) return 'video';
    return null;
  }
  // mídia nunca carrega por http (o navegador bloquearia): sobe para https
  const urlExibir = (m) => (/^http:\/\//i.test(m.url) ? m.url.replace(/^http:/i, 'https:') : m.url);
  const extPorMime = (mime) => ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'video/mp4': 'mp4', 'video/webm': 'webm' }[String(mime).split(';')[0]] || '');

  // base64 -> endereço que dá para exibir (pequeno: data:, grande: blob:)
  function dataOuBlob(mime, b64) {
    if (b64.length <= 270000) return 'data:' + mime + ';base64,' + b64;
    const bin = atob(b64); const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([arr], { type: mime }));
  }
  function dataUrlParaBlob(d) {
    const i = d.indexOf(','); const h = d.slice(0, i); const corpo = d.slice(i + 1);
    const mime = (h.match(/^data:([^;,]+)/) || [])[1] || 'application/octet-stream';
    if (!/;base64/.test(h)) return new Blob([decodeURIComponent(corpo)], { type: mime });
    const bin = atob(corpo); const arr = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
    return new Blob([arr], { type: mime });
  }
  async function blobDe(u) {
    if (u.startsWith('data:')) return dataUrlParaBlob(u);
    const r = await fetch(u, { referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error('falha ' + r.status);
    return r.blob();
  }

  // ---------- copiar / baixar ----------
  async function copiarTexto(t) {
    try { await navigator.clipboard.writeText(t); } catch {
      const ta = el('textarea', {}); ta.value = t; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* ignora */ }
      ta.remove();
    }
  }
  async function paraPng(blob) {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    return new Promise((ok, erro) => c.toBlob((b) => (b ? ok(b) : erro(new Error('png'))), 'image/png'));
  }
  async function copiarImagem(m) {
    const u = urlExibir(m);
    try {
      let b = await blobDe(u);
      if (b.type !== 'image/png') b = await paraPng(b);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]);
      toast('Imagem copiada ✓');
    } catch {
      if (u.startsWith('data:') || u.startsWith('blob:')) { toast('Não consegui copiar a imagem. Use Baixar.'); return; }
      await copiarTexto(u); toast('Copiei o link da imagem (o navegador não deixou copiar a foto).');
    }
  }
  function nomeArquivo(m, mime) {
    let base = '';
    try { base = decodeURIComponent(new URL(m.url).pathname.split('/').pop() || ''); } catch { /* data:/blob: */ }
    base = base.replace(/[^\w.-]+/g, '_').slice(0, 60);
    if (!/\.\w{2,5}$/.test(base)) base = (base || m.tipo + '-' + Date.now()) + '.' + (extPorMime(mime) || { imagem: 'jpg', audio: 'mp3', video: 'mp4' }[m.tipo] || 'bin');
    return base;
  }
  async function baixar(m) {
    const u = urlExibir(m);
    try {
      let href = u; let revogar = false; let mime = '';
      if (!u.startsWith('data:') && !u.startsWith('blob:')) { const b = await blobDe(u); mime = b.type; href = URL.createObjectURL(b); revogar = true; }
      else if (u.startsWith('data:')) mime = (u.match(/^data:([^;,]+)/) || [])[1] || '';
      const a = el('a', { href, download: nomeArquivo(m, mime) });
      document.body.appendChild(a); a.click(); a.remove();
      if (revogar) setTimeout(() => URL.revokeObjectURL(href), 4000);
      toast('Baixando…');
    } catch {
      window.open(u, '_blank', 'noopener');
      toast('Abri em outra aba — segure na mídia para salvar.');
    }
  }

  // ---------- ampliar imagem (tela cheia) ----------
  let lb = null;
  function abrirLightbox(m) {
    if (!lb) {
      lb = el('dialog', { class: 'lb' });
      document.body.appendChild(lb);
      lb.addEventListener('click', (e) => { if (e.target === lb) lb.close(); });
    }
    lb.textContent = '';
    lb.appendChild(el('div', { class: 'lbbox' },
      el('img', { src: urlExibir(m), alt: m.nome || 'imagem', class: 'lbimg' }),
      el('div', { class: 'acoes' },
        el('button', { class: 'mini', type: 'button', text: '⧉ Copiar', onclick: () => copiarImagem(m) }),
        el('button', { class: 'mini', type: 'button', text: '⬇ Baixar', onclick: () => baixar(m) }),
        el('button', { class: 'mini', type: 'button', text: '✕ Fechar', onclick: () => lb.close() }))));
    lb.showModal();
  }

  // ---------- mídia dentro da bolha ----------
  function itemMidia(m) {
    const src = urlExibir(m);
    if (m.tipo === 'imagem') {
      const img = el('img', { src, alt: m.nome || 'imagem', loading: 'lazy', referrerpolicy: 'no-referrer', class: 'mimg' });
      img.addEventListener('click', () => abrirLightbox(m));
      img.addEventListener('error', () => {
        if (img.parentNode) img.parentNode.replaceChild(el('a', { href: src, target: '_blank', rel: 'noopener noreferrer', class: 'merro', text: '🖼 Não consegui carregar a imagem. Toque para abrir.' }), img);
      });
      return el('div', { class: 'mitem' }, img);
    }
    if (m.tipo === 'youtube') {
      const id = (String(m.url).match(/[?&]v=([\w-]{6,})/) || [])[1] || '';
      const fr = el('iframe', { src: 'https://www.youtube-nocookie.com/embed/' + id, class: 'myt', loading: 'lazy', allowfullscreen: '', allow: 'accelerometer; autoplay; encrypted-media; picture-in-picture', title: m.nome || 'vídeo do YouTube' });
      return el('div', { class: 'mitem' }, fr, m.nome ? el('div', { class: 'mnome', text: m.nome }) : null);
    }
    if (m.tipo === 'audio') return el('div', { class: 'mitem' }, el('audio', { controls: '', preload: 'none', src }));
    return el('div', { class: 'mitem' }, el('video', { controls: '', playsinline: '', preload: 'metadata', src }));
  }
  const blocoMidia = (lista) => el('div', { class: 'midias' + (lista.length === 1 ? ' um' : '') }, lista.map(itemMidia));

  // ---------- markdown simples e SEGURO (só cria nós de texto/elementos; nunca innerHTML) ----------
  function mdInline(s) {
    const out = [];
    const rx = /!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|`([^`]+)`|\*([^*\s][^*]*?)\*|(https?:\/\/[^\s<>"')\]]+)/g;
    let i = 0; let m;
    while ((m = rx.exec(s))) {
      if (m.index > i) out.push({ t: 'txt', v: s.slice(i, m.index) });
      if (m[2] !== undefined) out.push({ t: 'img', alt: m[1], src: m[2] });
      else if (m[4] !== undefined) out.push({ t: 'a', href: m[4], c: mdInline(m[3]) });
      else if (m[5] !== undefined) out.push({ t: 'b', c: mdInline(m[5]) });
      else if (m[6] !== undefined) out.push({ t: 'cod', v: m[6] });
      else if (m[7] !== undefined) out.push({ t: 'i', c: mdInline(m[7]) });
      else if (m[8] !== undefined) {
        let u = m[8]; const corte = u.match(/[.,;:!?]+$/);
        if (corte) { u = u.slice(0, -corte[0].length); rx.lastIndex -= corte[0].length; }
        out.push({ t: 'url', href: u });
      }
      i = rx.lastIndex;
    }
    if (i < s.length) out.push({ t: 'txt', v: s.slice(i) });
    return out;
  }
  const RX_UL = /^\s*[-*•]\s+/;
  const RX_OL = /^\s*\d+[.)]\s+/;
  const RX_H = /^\s{0,3}#{1,6}\s+/;
  function mdParse(src) {
    const linhas = String(src || '').replace(/\r\n?/g, '\n').split('\n');
    const blocos = []; let i = 0;
    while (i < linhas.length) {
      const l = linhas[i];
      if (/^```/.test(l)) {
        const cod = []; i++;
        while (i < linhas.length && !/^```/.test(linhas[i])) cod.push(linhas[i++]);
        i++; blocos.push({ t: 'pre', v: cod.join('\n') }); continue;
      }
      if (!l.trim()) { i++; continue; }
      if (RX_H.test(l)) { blocos.push({ t: 'h', c: mdInline(l.replace(RX_H, '')) }); i++; continue; }
      if (RX_UL.test(l) || RX_OL.test(l)) {
        const ordenada = RX_OL.test(l); const rx = ordenada ? RX_OL : RX_UL; const it = [];
        while (i < linhas.length && rx.test(linhas[i])) it.push(mdInline(linhas[i++].replace(rx, '')));
        blocos.push({ t: ordenada ? 'ol' : 'ul', it }); continue;
      }
      const p = [];
      while (i < linhas.length && linhas[i].trim() && !/^```/.test(linhas[i]) && !RX_UL.test(linhas[i]) && !RX_OL.test(linhas[i]) && !RX_H.test(linhas[i])) p.push(mdInline(linhas[i++]));
      blocos.push({ t: 'p', l: p });
    }
    return blocos;
  }
  function mdNos(pai, nos, semLink) {
    nos.forEach((n) => {
      if (n.t === 'txt') pai.appendChild(document.createTextNode(n.v));
      else if (n.t === 'b' || n.t === 'i') { const e = document.createElement(n.t === 'b' ? 'strong' : 'em'); mdNos(e, n.c, true); pai.appendChild(e); }
      else if (n.t === 'cod') pai.appendChild(el('code', { text: n.v }));
      else if (n.t === 'img') {
        const u = urlSegura(n.src, true);
        if (u) pai.appendChild(blocoMidia([{ tipo: 'imagem', url: u, nome: n.alt }])); else pai.appendChild(document.createTextNode(n.alt || ''));
      } else { // 'a' ou 'url'
        const u = urlSegura(n.href); const rotulo = n.t === 'a' ? n.c : [{ t: 'txt', v: n.href }];
        if (!u || semLink) { mdNos(pai, rotulo, true); return; }
        const tipo = tipoPorUrl(u);
        if (tipo) { pai.appendChild(blocoMidia([{ tipo, url: u }])); return; } // foto/áudio/vídeo nunca fica como link solto
        const a = el('a', { href: u, target: '_blank', rel: 'noopener noreferrer nofollow' });
        mdNos(a, rotulo, true); pai.appendChild(a);
      }
    });
  }
  function mdRender(blocos) {
    const raiz = el('div', { class: 'md' });
    blocos.forEach((b) => {
      if (b.t === 'pre') raiz.appendChild(el('pre', {}, el('code', { text: b.v })));
      else if (b.t === 'h') { const h = el('h4', {}); mdNos(h, b.c); raiz.appendChild(h); }
      else if (b.t === 'ul' || b.t === 'ol') {
        const lista = el(b.t, {});
        b.it.forEach((nos) => { const li = el('li', {}); mdNos(li, nos); lista.appendChild(li); });
        raiz.appendChild(lista);
      } else {
        const p = el('p', {});
        b.l.forEach((nos, k) => { if (k) p.appendChild(el('br', {})); mdNos(p, nos); });
        raiz.appendChild(p);
      }
    });
    return raiz;
  }

  // ---------- bolhas ----------
  function bolhaMsg(m, semAcoes) {
    if (m.r === 'u') return el('div', { class: 'bub u', text: m.t });
    const temMidia = !!(m.m && m.m.length);
    const b = el('div', { class: 'bub a' + (temMidia ? ' tem-midia' : '') + (m.erro ? ' erro' : '') });
    if (temMidia) b.appendChild(blocoMidia(m.m));
    if (m.t) b.appendChild(mdRender(mdParse(m.t)));
    if (!semAcoes && !m.erro && (m.t || temMidia)) {
      const ac = el('div', { class: 'acoes' });
      if (m.t) ac.appendChild(el('button', { class: 'mini', type: 'button', text: '📋 Copiar', onclick: async () => { await copiarTexto(m.t); toast('Texto copiado ✓'); } }));
      if (temMidia) ac.appendChild(el('button', { class: 'mini', type: 'button', text: '⬇ Baixar', onclick: async () => { for (const x of m.m) { await baixar(x); await new Promise((r) => setTimeout(r, 400)); } } }));
      b.appendChild(ac);
    }
    return b;
  }
  function adicionar(m, guardar) {
    if (guardar !== false) { msgs.push(m); salvarHist(); }
    $('chatLog').appendChild(bolhaMsg(m));
    rolar();
  }
  function desenhar() {
    const log = $('chatLog'); log.textContent = '';
    if (!msgs.length) log.appendChild(bolhaMsg({ r: 'a', t: BOAS_VINDAS }, true));
    msgs.forEach((m) => log.appendChild(bolhaMsg(m)));
    rolar();
  }
  function digitando(txt) {
    const st = el('span', { text: txt });
    const b = el('div', { class: 'bub a digitando' }, el('span', { class: 'pt' }), el('span', { class: 'pt' }), el('span', { class: 'pt' }), st);
    $('chatLog').appendChild(b); rolar();
    return { set: (t) => { st.textContent = t; }, fim: () => b.remove() };
  }

  // ---------- o cérebro: registry -> IA decide -> proxy -> mídia/resumo ----------
  async function carregarRegistro(forcar) {
    if (!forcar && registro.itens.length && Date.now() - registro.t < 60000) return registro.itens;
    try { const j = await api('/v1/registry'); registro = { t: Date.now(), itens: j.itens || [] }; } catch (e) { if (!registro.itens.length) throw e; }
    return registro.itens;
  }
  const PARADAS = new Set('de da do das dos em um uma uns umas me mim te manda mande mostra mostre mostrar quero queria qual quais como para por com sem que os as no na nos nas hoje agora aqui favor pode fazer faz ver'.split(' '));
  // Com muitos itens, só os mais parecidos com a conversa vão no prompt (sem lista fixa no código).
  function escolherItens(itens, conversa, limite) {
    const tools = itens.filter((i) => i.tipo !== 'ia_texto' && i.tipo !== 'ia_imagem');
    const max = limite || 40;
    if (tools.length <= max) return tools;
    const toks = norm(conversa).split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !PARADAS.has(t)).map((t) => { const s = t.replace(/s$/, ''); return s.length > 6 ? s.slice(0, 6) : s; });
    return tools.map((i, idx) => {
      const alvo = norm(i.alias + ' ' + (i.descricao || '')); let p = 0;
      toks.forEach((t) => { if (alvo.includes(t)) p += norm(i.alias).includes(t) ? 3 : 1; });
      return { i, p, idx };
    }).sort((a, b) => b.p - a.p || a.idx - b.idx).slice(0, max).map((x) => x.i);
  }
  function montarSystem(itens, total, temImagem) {
    const linhas = itens.map((i) => {
      const d = (i.descricao || '').slice(0, 220);
      return `- ${i.alias} [${i.tipo}]: ${d || '(sem descrição)'}${/Ex:/i.test(d) ? '' : ' — base: ' + i.url}`;
    }).join('\n');
    return 'Você é o assistente do painel "Chave Mestra", um hub que guarda APIs e as chama com segurança. Responda sempre em português do Brasil, curto e direto, em markdown simples (negrito, listas, links).\n\n'
      + 'FERRAMENTAS: para consultar uma API cadastrada, responda SOMENTE com um bloco JSON, sem texto antes nem depois:\n'
      + '{"acao":"proxy","alias":"<apelido>","path":"/caminho?param=valor","legenda":"frase curta opcional"}\n'
      + '- "alias" tem que ser exatamente um dos apelidos da lista. Nunca invente apelidos.\n'
      + '- "path" segue o exemplo "Ex:" da descrição, trocando os valores (sempre começando com /). Pode usar "query":{"a":"b"} para parâmetros.\n'
      + '- Use "method":"POST" e "body":{...} só se a descrição pedir.\n'
      + '- Se faltar um dado (ex.: latitude/longitude de uma cidade), consulte antes outra API que forneça (geocodificação/mapas) ou use seu conhecimento aproximado.\n'
      + '- Fotos, áudios e vídeos devolvidos pelas APIs aparecem sozinhos no chat: NÃO escreva links de mídia; apenas comente. Em "legenda" coloque uma frase curta e simpática para acompanhar a mídia.\n'
      + '- REGRA DE OURO: NUNCA invente URL, link ou imagem markdown. Pediu foto, áudio, vídeo ou dado que uma API cadastrada cobre? Sua resposta é SÓ o JSON da ação, sem texto. Ex.: "foto de gato" -> {"acao":"proxy","alias":"gato","path":"/images/search","legenda":"Aqui está um gatinho pra você! 🐱"}\n'
      + '- Ao receber [Resultado ...], responda com os dados REAIS, formatados: **título** na primeira linha e uma lista curta com o essencial. Nunca invente o que não está no resultado. Se deu erro, explique em uma frase ou tente outro caminho.\n'
      + '- Se a pergunta não precisa de API (conversa, explicação), responda direto, sem JSON.\n'
      + (temImagem ? '- Para CRIAR uma imagem nova que as APIs não têm (ex.: "desenhe um dragão azul"), responda só com {"acao":"imagem","prompt":"descrição detalhada em inglês"}. Para foto de algo que uma API de fotos cobre, use a API.\n' : '- Não há gerador de imagens: não use "acao":"imagem".\n')
      + `\nAPIs CADASTRADAS (${itens.length}${total > itens.length ? ' mais parecidas de ' + total : ''}):\n` + (linhas || '(nenhuma ainda)');
  }
  // acha o primeiro objeto JSON com "acao" dentro de um texto (aceita texto/cercas em volta)
  function acharAcao(texto) {
    const s = String(texto || '');
    for (let ini = s.indexOf('{'); ini !== -1; ini = s.indexOf('{', ini + 1)) {
      let prof = 0; let str = false; let esc = false;
      for (let k = ini; k < s.length; k++) {
        const c = s[k];
        if (str) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
        if (c === '"') str = true;
        else if (c === '{') prof++;
        else if (c === '}') {
          prof--;
          if (prof === 0) {
            try { const o = JSON.parse(s.slice(ini, k + 1)); if (o && typeof o === 'object' && o.acao) return { obj: o, ini, fim: k + 1 }; } catch { /* não era JSON */ }
            break;
          }
        }
      }
    }
    return null;
  }
  const extrairAcao = (texto) => { const a = acharAcao(texto); return a ? a.obj : null; };
  // tira da resposta final qualquer JSON de ação que a IA tenha deixado escapar
  function limparResposta(texto) {
    let t = String(texto || '').replace(/```(?:json)?\s*\{[\s\S]*?"acao"[\s\S]*?\}\s*```/g, '');
    for (let a = acharAcao(t); a; a = acharAcao(t)) t = t.slice(0, a.ini) + t.slice(a.fim);
    return t.trim();
  }

  // resultado grande -> versão curta para a IA ler (sem links de mídia, que o chat já mostra)
  function podar(n, d) {
    d = d || 0;
    if (typeof n === 'string') return n.length > 400 ? n.slice(0, 400) + '…' : n;
    if (n === null || typeof n !== 'object') return n;
    if (d > 6) return '…';
    if (Array.isArray(n)) {
      const lim = d < 2 ? 8 : 4;
      const a = n.map((x) => podar(x, d + 1)).filter((x) => x !== undefined).slice(0, lim);
      if (n.length > lim) a.push(`…(+${n.length - lim} itens)`);
      return a;
    }
    const o = {}; let c = 0;
    for (const [k, v] of Object.entries(n)) {
      if (v === null || v === '' || (typeof v === 'string' && urlSegura(v) && tipoPorUrl(urlSegura(v)))) continue;
      const p = podar(v, d + 1);
      if (p && typeof p === 'object' && !Object.keys(p).length) continue;
      if (++c > 40) { o['…'] = 'mais campos omitidos'; break; }
      o[k] = p;
    }
    return o;
  }
  const DICA_IMG = /(image|img|foto|photo|picture|thumb|avatar|poster|cover|sprite|front_default|artwork)/i;
  // procura fotos/áudios/vídeos em QUALQUER resposta JSON (genérico, sem saber qual API é)
  function acharMidias(corpo) {
    const achados = []; const vistos = new Set();
    const fila = [{ n: corpo, d: 0, k: '' }];
    for (let q = 0; q < fila.length && q < 2000; q++) {
      const { n, d, k } = fila[q];
      if (typeof n === 'string') {
        const s = n.startsWith('//') ? 'https:' + n : n;
        const u = urlSegura(s); if (!u || vistos.has(u)) continue;
        const ult = k.split('.').pop();
        const tipo = tipoPorUrl(u) || (DICA_IMG.test(ult) ? 'imagem' : null);
        if (!tipo) continue;
        vistos.add(u);
        achados.push({ tipo, url: u, nome: '', ordem: d * 10 - (/(official|artwork|large|original|full|regular|hd)/i.test(k) ? 30 : 0), q });
      } else if (n && typeof n === 'object' && d < 8) {
        for (const [kk, v] of Object.entries(n)) fila.push({ n: v, d: d + 1, k: k + '.' + kk });
      }
    }
    achados.sort((a, b) => a.ordem - b.ordem || a.q - b.q);
    const cont = { imagem: 0, audio: 0, video: 0 }; const lim = { imagem: 12, audio: 2, video: 2 };
    return achados.filter((a) => (cont[a.tipo]++ < lim[a.tipo])).map(({ tipo, url, nome }) => ({ tipo, url, nome }));
  }
  function midiasDoProxy(r) {
    const ct = String(r.contentType || '').split(';')[0].trim().toLowerCase();
    const tipo = ct.startsWith('image/') ? 'imagem' : ct.startsWith('audio/') ? 'audio' : ct.startsWith('video/') ? 'video' : null;
    if (tipo && r.bodyBase64) return [{ tipo, url: dataOuBlob(ct, r.bodyBase64), nome: '' }];
    if (tipo === 'imagem' && typeof r.body === 'string') return [{ tipo, url: 'data:' + ct + ';charset=utf-8,' + encodeURIComponent(r.body), nome: '' }]; // svg vem como texto
    return acharMidias(r.body);
  }

  async function executar(acao, itens) {
    if (acao.acao === 'imagem') {
      const prompt = String(acao.prompt || '').slice(0, 1000);
      if (!prompt) return { erro: 'faltou o "prompt" da imagem.' };
      const corpo = { prompt };
      if (acao.size && /^\d{2,5}x\d{2,5}$/.test(acao.size)) corpo.size = acao.size;
      const r = await api('/v1/image', { method: 'POST', body: corpo });
      const url = r.url || (r.base64 ? dataOuBlob(r.mime || 'image/png', r.base64) : '');
      if (!url) return { erro: 'a geração não devolveu imagem.' };
      return { midias: [{ tipo: 'imagem', url, nome: prompt.slice(0, 40) }], pequeno: true, soMidia: true, observacao: '[Resultado imagem] Imagem criada e já exibida ao usuário.' };
    }
    if (acao.acao !== 'proxy') return { erro: 'ação desconhecida: use "proxy" ou "imagem".' };
    const alias = String(acao.alias || '').toLowerCase().trim();
    const item = itens.find((i) => i.alias === alias && i.tipo !== 'ia_texto' && i.tipo !== 'ia_imagem');
    if (!item) return { erro: `o apelido "${alias}" não existe. Use exatamente um da lista.` };
    let path = String(acao.path || '').trim();
    if (/^https?:\/\//i.test(path)) {
      if (path.startsWith(item.url)) path = path.slice(item.url.length);
      else return { erro: 'o "path" tem que ser relativo (começando com /), sem o endereço completo.' };
    }
    if (path && !path.startsWith('/')) path = '/' + path;
    const metodo = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(String(acao.method).toUpperCase()) ? String(acao.method).toUpperCase() : 'GET';
    const corpo = { alias: item.alias, path, method: metodo };
    if (acao.query && typeof acao.query === 'object') corpo.query = acao.query;
    if (acao.body !== undefined && metodo !== 'GET') corpo.body = acao.body;
    const r = await api('/v1/proxy', { method: 'POST', body: corpo });
    const ct = String(r.contentType || '');
    let midias = midiasDoProxy(r);
    if (item.alias === 'youtube' && r.body && Array.isArray(r.body.items)) {
      const vids = r.body.items.filter((v) => v.id && v.id.videoId).slice(0, 5)
        .map((v) => ({ tipo: 'youtube', url: 'https://www.youtube.com/watch?v=' + v.id.videoId, nome: (v.snippet && v.snippet.title) || '' }));
      if (vids.length) midias = vids;
    }
    let dados;
    if (r.bodyBase64 || /^(image|audio|video)\//i.test(ct)) dados = `(conteúdo ${ct} já exibido ao usuário)`;
    else if (typeof r.body === 'string') dados = r.body.slice(0, 3000);
    else dados = JSON.stringify(podar(r.body)).slice(0, 6000);
    return {
      midias,
      pequeno: r.ok && dados.length < 800,
      soMidia: !!(r.bodyBase64 || /^(image|audio|video)\//i.test(ct)),
      observacao: `[Resultado ${item.alias} — status ${r.status}${r.ok ? '' : ' (ERRO)'}${midias.length ? '; ' + midias.length + ' mídia(s) já exibida(s) ao usuário' : ''}] ${dados}`,
    };
  }
  function montarPrompt(cena, ultimo, sys) {
    // Histórico sem links: se um link inventado antigo voltar no prompt, a IA repete o erro.
    const semLinks = (t) => String(t).replace(/!\[[^\]]*\]\([^)]*\)/g, '[mídia]').replace(/https?:\/\/\S+/g, '[link]');
    const hist = msgs.slice(-9).map((m) => (m.r === 'u' ? 'Usuário: ' : 'Assistente: ') + semLinks(m.t).slice(0, 600) + (m.m && m.m.length ? ` [mostrou ${m.m.length} mídia(s)]` : '')).join('\n');
    return hist + '\n' + cena.join('\n') + (ultimo ? '\n[Instrução] Responda agora ao usuário com o que já tem, sem JSON.' : '') + '\nAssistente:';
  }

  // Atalho direto e REAL: pedido claro que casa com um item cadastrado vai
  // direto pra API pela Chave Mestra, sem depender da IA decidir.
  // Nada de lista fixa de conteúdo: casa pelo apelido/descrição do registro.
  function atalhoDireto(texto, reg) {
    const t = ' ' + norm(texto) + ' ';
    const nums = { um:1, uma:1, dois:2, duas:2, tres:3, quatro:4, cinco:5, seis:6, sete:7, oito:8, nove:9, dez:10 };
    let qtd = 1;
    const mNum = t.match(/\b(\d{1,2})\b/); if (mNum) qtd = Math.min(12, parseInt(mNum[1], 10));
    else for (const [palavra, n] of Object.entries(nums)) if (t.includes(' ' + palavra + ' ')) { qtd = n; break; }
    const sinonimos = { dolar:'cambio', euro:'cambio', tempo:'clima', paisagem:'imagens', floresta:'imagens', natureza:'imagens', feriado:'feriados', frase:'frases', pais:'paises', livro:'livros', serie:'series', filme:'series' };
  
  // CEP: número ou cidade -> consulta real no ViaCEP, IA não inventa
  if (t.includes(' cep ')) {
    const dig = t.replace(/\D/g, '');
    if (dig.length >= 8) return { acao: 'proxy', alias: 'cep', path: '/ws/' + dig.slice(0, 8) + '/json/', legenda: '' };
    const estados = { bahia:'BA', 'sao paulo':'SP', 'rio de janeiro':'RJ', 'minas gerais':'MG', parana:'PR', 'rio grande do sul':'RS', pernambuco:'PE', ceara:'CE', para:'PA', 'santa catarina':'SC', goias:'GO', maranhao:'MA', paraiba:'PB', amazonas:'AM', 'espirito santo':'ES', 'mato grosso':'MT', 'rio grande do norte':'RN', alagoas:'AL', piaui:'PI', 'distrito federal':'DF', 'mato grosso do sul':'MS', sergipe:'SE', rondonia:'RO', tocantins:'TO', acre:'AC', amapa:'AP', roraima:'RR' };
    let resto = norm(texto).replace(/[^a-z0-9 ]/g, ' ').replace(/.*cep/, '').replace(/\b(de|da|do|qual|e|o)\b/g, ' ').trim();
    let uf = '';
    for (const [nome, sigla] of Object.entries(estados)) if (resto.endsWith(nome)) { uf = sigla; resto = resto.slice(0, -nome.length).trim(); break; }
    const mUf = resto.match(/\b([a-z]{2})$/); if (!uf && mUf) { uf = mUf[1].toUpperCase(); resto = resto.slice(0, -2).trim(); }
    if (resto && uf) return { acao: 'proxy', alias: 'cep', path: '/ws/' + uf + '/' + encodeURIComponent(resto) + '/centro/json/', legenda: '' };
  }
  let alvo = null;
  // Pediu YouTube explicitamente? É vídeo, não foto do assunto.
  if (t.includes(' youtube ')) {
    const yt = reg.find((i) => i.alias === 'youtube');
    if (yt) {
      const q = norm(texto).replace(/youtube/g, '').replace(/\b(busca|buscar|procura|video|videos|manda|mande|mim|me|quero|um|uma|de|do|da|no|na|canal)\b/g, ' ').trim() || 'gato';
      return { acao: 'proxy', alias: 'youtube', path: '/search?part=snippet&q=' + encodeURIComponent(q) + '&type=video&maxResults=3', legenda: 'Aqui estão os vídeos! ▶️' };
    }
  }
    for (const item of reg) {
      if (item.tipo === 'ia_texto' || item.tipo === 'ia_imagem') continue;
      const partes = norm(item.alias).split(/[^a-z0-9]+/).filter(Boolean);
      if (partes.some((p) => t.includes(' ' + p + ' ') || t.includes(' ' + p + 's '))) { alvo = item; break; }
    }
    if (!alvo) for (const [palavra, alias] of Object.entries(sinonimos)) {
      if (t.includes(' ' + palavra + ' ') || t.includes(' ' + palavra + 's ')) { alvo = reg.find((i) => i.alias === alias); if (alvo) break; }
    }
    if (!alvo) return null;
    const querMidia = /foto|imagem|imagens|audio|video|manda|mande|mostra|mostre|quero|ver\b/.test(t);
    const querDado = /clima|tempo|dolar|euro|cambio|cep|feriado|frase|horario|hora|ip\b|pokemon|pais|livro|serie|cripto|bitcoin|bolsa|acao|selic/.test(t);
    if (!querMidia && !querDado) return null;
    const mEx = String(alvo.descricao || '').match(/Ex:\s*(\/\S+)/);
    let path = mEx ? mEx[1] : '';
    if (alvo.alias === 'piada') path = '/joke/Any?safe-mode&lang=pt';
  if (alvo.alias === 'gato' && qtd > 1) path = '/images/search?limit=' + qtd;
    if (alvo.alias === 'cachorro') {
      const racas = { 'pastor alemao':'german', 'golden':'retriever/golden', 'labrador':'labrador', 'pug':'pug', 'husky':'husky', 'poodle':'poodle', 'bulldog':'bulldog/french', 'beagle':'beagle', 'dalmata':'dalmatian', 'chihuahua':'chihuahua', 'rottweiler':'rottweiler', 'doberman':'doberman', 'boxer':'boxer', 'corgi':'corgi/cardigan', 'shiba':'shiba', 'akita':'akita', 'pinscher':'pinscher/miniature', 'salsicha':'dachshund', 'vira lata':'mix', 'pitbull':'pitbull', 'labradoodle':'labradoodle', 'border collie':'collie/border', 'sao bernardo':'stbernard', 'galgo':'greyhound/italian', 'maltes':'maltese', 'yorkshire':'terrier/yorkshire', 'shih tzu':'shihtzu', 'lhasa':'lhasa', 'spitz':'pomeranian', 'lulu':'pomeranian', 'samoyeda':'samoyed', 'dogo':'dane/great' };
      for (const [nome, slug] of Object.entries(racas)) if (t.includes(nome)) { path = '/breed/' + slug + '/images/random' + (qtd > 1 ? '/' + qtd : ''); break; }
    }
  if (alvo.alias === 'cachorro' && qtd > 1) path = '/breeds/image/random/' + qtd;
    if (alvo.alias === 'imagens') path = '/seed/' + Math.floor(Math.random() * 1e9) + '/800/600';
    if (alvo.alias === 'cep') { const cep = t.replace(/\D/g, '').slice(0, 8); if (cep.length === 8) path = '/ws/' + cep + '/json/'; }
    return { acao: 'proxy', alias: alvo.alias, path, legenda: querMidia ? 'Aqui está! ✨' : '' };
  }

  function listaCapacidades(reg) {
    const grupos = {};
    for (const i of reg) { const g = i.grupo || i.group || i.tipo || 'outros'; (grupos[g] = grupos[g] || []).push(i); }
    const nomes = { 'publicas-gratis':'APIs públicas grátis', 'com-chave':'Com chave sua', 'filmes':'Filmes e séries', 'imagem-video':'Criar imagem e vídeo', 'api':'APIs cadastradas', 'ia_texto':'IA de conversa', 'ia_imagem':'Criar imagem', 'url_publica':'Endereços públicos', 'outros':'Outros' };
    let out = '**Tudo que eu posso fazer** (' + reg.length + ' itens cadastrados):';
    for (const [g, itens] of Object.entries(grupos)) {
      out += '\n\n**' + (nomes[g] || g) + ':**';
      for (const i of itens) out += '\n- **' + i.alias + '**: ' + String(i.descricao || i.description || '').split('. Ex:')[0];
    }
    return out + '\n\nÉ só pedir do seu jeito.';
  }
  async function responder(ind) {
    let reg = []; try { reg = await carregarRegistro(); } catch { /* conversa normal sem APIs */ }
    const conversa = msgs.filter((m) => m.r === 'u').slice(-2).map((m) => m.t).join(' ');
    const sys = montarSystem(escolherItens(reg, conversa), reg.filter((i) => i.tipo !== 'ia_texto' && i.tipo !== 'ia_imagem').length, reg.some((i) => i.tipo === 'ia_imagem'));
    const prov = $('chatProv').value.trim();
    const cena = []; const midias = []; const feitas = new Set(); let legenda = '';
    // 1) pedido claro -> API direto (real, sem a IA inventar nem enrolar)
    const ultima = [...msgs].reverse().find((m) => m.r === 'u');
    if (ultima && /o que (voce|vc) (pode|sabe) fazer|lista(r)? (tudo|suas|as) (funcoes|capacidades|apis)/.test(norm(ultima.t))) {
      return { texto: listaCapacidades(reg), midias: [] };
    }
    const atalho = ultima && atalhoDireto(ultima.t, reg);
    if (atalho) {
      ind.set('Consultando ' + atalho.alias + '…');
      try {
        const ex = await executar(atalho, reg);
        if (!ex.erro) {
          ex.midias.forEach((m) => midias.push(m));
          if (ex.midias.length) return { texto: atalho.legenda || 'Aqui está! ✨', midias };
          cena.push(ex.observacao); // dado real: a IA só resume
        }
      } catch { /* cai pro caminho normal com a IA */ }
    }
    for (let passo = 0; passo <= CHAT.passos; passo++) {
      const ultimo = passo === CHAT.passos;
      ind.set(passo ? 'Analisando o resultado…' : 'Pensando…');
      const body = { prompt: montarPrompt(cena, ultimo, sys), system: sys, max_tokens: 900, temperature: 0.3 };
      if (prov) body.provider = prov;
      const r = await api('/v1/ai', { method: 'POST', body });
      const acao = ultimo ? null : extrairAcao(r.text);
      if (!acao) return { texto: limparResposta(r.text) || legenda || (midias.length ? 'Aqui está! ✨' : 'Não consegui concluir esse pedido.'), midias };
      const sig = JSON.stringify([acao.acao, acao.alias, acao.path, acao.query, acao.prompt]);
      if (feitas.has(sig)) { cena.push('[Aviso] Você já fez essa mesma consulta. Responda ao usuário com o que já tem.'); continue; }
      feitas.add(sig);
      cena.push('[Ação] ' + JSON.stringify({ acao: acao.acao, alias: acao.alias, path: acao.path, query: acao.query, prompt: acao.prompt }));
      ind.set(acao.acao === 'imagem' ? 'Gerando a imagem…' : `Consultando ${acao.alias}…`);
      try {
        const ex = await executar(acao, reg);
        if (ex.erro) { cena.push('[Erro] ' + ex.erro); continue; }
        ex.midias.forEach((m) => { if (!midias.some((x) => x.url === m.url)) midias.push(m); });
        if (acao.legenda) legenda = String(acao.legenda).slice(0, 300);
        cena.push(ex.observacao);
        if (ex.midias.length && ex.pequeno && (legenda || ex.soMidia)) return { texto: legenda || 'Aqui está! ✨', midias }; // atalho: mídia pronta, sem 2ª chamada à IA
      } catch (e) { cena.push('[Erro] ' + e.message); }
    }
    return { texto: legenda || 'Não consegui concluir esse pedido.', midias };
  }

  // ---------- enviar, chips, limpar ----------
  async function enviarChat(textoPronto) {
    if (ocupado) return;
    const t = String(textoPronto || $('chatIn').value).trim(); if (!t) return;
    $('chatIn').value = ''; ocupado = true; $('chatBtn').disabled = true;
    adicionar({ r: 'u', t, ts: Date.now() });
    const ind = digitando('Pensando…');
    try {
      const res = await responder(ind);
      ind.fim(); adicionar({ r: 'a', t: res.texto, m: res.midias, ts: Date.now() });
    } catch (e) { ind.fim(); adicionar({ r: 'a', t: '⚠ ' + e.message, erro: true }, false); }
    ocupado = false; $('chatBtn').disabled = false; $('chatIn').focus();
  }
  $('chatBtn').onclick = () => enviarChat();
  $('chatIn').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) enviarChat(); });
  $('chatLimpar').onclick = () => { if (!confirm('Apagar toda a conversa deste aparelho?')) return; msgs = []; salvarHist(); desenhar(); };
  carregarHist(); desenhar();

  // ---------- backup ----------
  async function carregarStats() {
    try {
      const s = await api('/admin/stats');
      $('statsBox').textContent = `Persistência: ${s.modo}\nTotal de itens: ${s.total} (editáveis: ${s.editaveis})\nPor tipo: ${JSON.stringify(s.porTipo)}\nGrupos: ${Object.keys(s.porGrupo).length}`;
      const av = $('avisos'); av.textContent = '';
      s.avisos.forEach((a) => av.appendChild(el('div', { class: 'aviso', text: '⚠ ' + a })));
    } catch (e) { /* ignora */ }
  }
  $('expBtn').onclick = async () => {
    try {
      const r = await fetch('/admin/export', { headers: { 'x-master-key': KEY } });
      if (!r.ok) throw new Error('Falha ao exportar.');
      const blob = await r.blob();
      const a = el('a', { href: URL.createObjectURL(blob), download: 'chave-mestra-registro.json' });
      document.body.appendChild(a); a.click(); a.remove();
      toast('Exportado. Guarde com cuidado: tem chaves em texto puro.');
    } catch (e) { toast(e.message); }
  };
  $('impFile').addEventListener('change', async (e) => { const f = e.target.files[0]; if (f) $('impTxt').value = await f.text(); });
  $('impBtn').onclick = async () => {
    let dados;
    try { dados = JSON.parse($('impTxt').value); } catch { $('impMsg').textContent = 'JSON inválido.'; $('impMsg').className = 'msg bad'; return; }
    const modo = $('impModo').value;
    if (modo === 'substituir' && !confirm('Isso apaga todos os itens atuais e coloca os do arquivo. Continuar?')) return;
    const body = Array.isArray(dados) ? { itens: dados, modo } : { ...dados, modo };
    try {
      const r = await api('/admin/import', { method: 'POST', body });
      $('impMsg').className = 'msg ok';
      $('impMsg').textContent = `Importados: ${r.importados}${r.totalErros ? ' · com erro: ' + r.totalErros : ''}`;
      $('impTxt').value = ''; carregarItens(true); carregarStats();
    } catch (e) { $('impMsg').textContent = e.message; $('impMsg').className = 'msg bad'; }
  };

  function carregarTudo() { carregarItens(true).catch((e) => toast(e.message)); carregarStats(); }

  // entrada automática se a aba já tinha sessão
  if (KEY) api('/admin/ping').then(() => { show(true); carregarTudo(); }).catch(() => show(false)); else show(false);
})();
