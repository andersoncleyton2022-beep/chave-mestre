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
  let usoBuscaPainel = {}; // NOVO (Parte 2): usadas este mês por chave de busca (alias -> uso)
  async function carregarItens(reset) {
    if (reset) { off = 0; $('lista').textContent = ''; }
    const q = encodeURIComponent($('busca').value.trim());
    // NOVO (Parte 2): cota das chaves de busca, pra mostrar no cartão.
    try { const u = await api('/admin/busca/uso'); usoBuscaPainel = {}; (u.chaves || []).forEach((c) => { usoBuscaPainel[c.alias] = c; }); (u.avisos || []).forEach((a) => toast('⚠ ' + a)); } catch { /* painel segue sem o selo */ }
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
        // NOVO (Parte 2): "usadas este mês" ao lado da chave de busca.
        usoBuscaPainel[it.alias] ? el('span', { class: 'badge' + (usoBuscaPainel[it.alias].pertoLimite ? ' env' : ''), text: `🔎 ${usoBuscaPainel[it.alias].usadas}/${usoBuscaPainel[it.alias].limite} este mês` }) : null,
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
      const salvo = await api('/admin/items/' + encodeURIComponent(alias), { method: 'PUT', body });
      $('dlg').close();
      // NOVO (fila de desejos): API nova pode resolver pedido anotado.
      toast(salvo.desejosParecidos && salvo.desejosParecidos.length
        ? `Salvo ✓ — ${salvo.desejosParecidos.length} desejo(s) parecido(s) na aba Desejos, marque "Já cadastrei"`
        : 'Salvo ✓');
      carregarItens(true); carregarStats();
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
    // NOVO (fila de desejos): sugere marcar resolvidos os pedidos parecidos.
    if (r.desejosParecidos && r.desejosParecidos.length) {
      card.appendChild(el('p', { class: 'warn', text: `💭 ${r.desejosParecidos.length} desejo(s) parecido(s) na fila: ${r.desejosParecidos.map((d) => '"' + d.exemplo + '"').join(', ')} — abra a aba Desejos e toque em "Já cadastrei".` }));
    }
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
  let anexoPendente = null; // NOVO (20/12/2026): foto/áudio anexado pra IA ver/ouvir {tipo,mime,base64,url,nome}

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
    if (m.r === 'u') {
      if (m.m && m.m.length) {
        const b = el('div', { class: 'bub u tem-midia' });
        b.appendChild(blocoMidia(m.m));
        if (m.t) b.appendChild(el('div', { text: m.t }));
        return b;
      }
      return el('div', { class: 'bub u', text: m.t });
    }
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
    const tools = itens.filter((i) => i.tipo !== 'ia_texto' && i.tipo !== 'ia_imagem' && i.grupo !== 'busca' && !/^(tavily|serper|exa)(-|$)/.test(i.alias)); // NOVO (Parte 2): busca não é API da lista, é ferramenta própria
    const max = limite || 40;
    if (tools.length <= max) return tools;
    const toks = norm(conversa).split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !PARADAS.has(t)).map((t) => { const s = t.replace(/s$/, ''); return s.length > 6 ? s.slice(0, 6) : s; });
    return tools.map((i, idx) => {
      const alvo = norm(i.alias + ' ' + (i.descricao || '')); let p = 0;
      toks.forEach((t) => { if (alvo.includes(t)) p += norm(i.alias).includes(t) ? 3 : 1; });
      return { i, p, idx };
    }).sort((a, b) => b.p - a.p || a.idx - b.idx).slice(0, max).map((x) => x.i);
  }
  function montarSystem(itens, total, temImagem, temBusca) { // NOVO (Parte 2): temBusca liga a busca na web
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
      + '- O "Ex:" da descrição é só o FORMATO, nunca a resposta: os valores do exemplo (cidade, raça, título, moeda, nome) NÃO podem ser reusados quando o usuário pediu outra coisa específica. Troque pelos valores do pedido dele.\n'
      + '- Você é o tradutor do pedido: converta o termo específico do usuário pro formato que a API recebe (raça de cachorro/gato pro nome em inglês/slug, cidade pra latitude/longitude aproximadas ou consulte outra API antes, título/nome pro termo de busca, moeda pro código USD/EUR...). Pedido específico NUNCA vira pedido genérico e nunca é respondido de memória.\n'
      + '- Não peça esclarecimento quando uma API cadastrada pode tentar: monte a ação com o termo traduzido. Se a API devolver erro, aí sim explique ou tente outro caminho.\n'
      + '- Ao receber [Resultado ...], responda com os dados REAIS, formatados: **título** na primeira linha e uma lista curta com o essencial. Nunca invente o que não está no resultado. Se deu erro, explique em uma frase ou tente outro caminho.\n'
      + '- Se a pergunta não precisa de API (conversa, explicação), responda direto, sem JSON.\n'
      + '- SEM API: se o pedido precisa de dado atual/de fora, mídia ou consulta específica e NENHUMA API da lista serve (e você não pode responder com certeza do seu conhecimento), responda SOMENTE {"acao":"sem_api"}. O pedido fica anotado na fila de desejos. Não use para conversa nem para o que você sabe.\n'
      + (temBusca ? '- BUSCA NA WEB: as APIs específicas da lista têm PRIORIDADE. Só quando NENHUMA delas serve e a pergunta é sobre fato atual ou desconhecido, responda SOMENTE {"acao":"busca","busca":"consulta curta de busca"}. Uma busca só. Ao receber [Resultado busca], responda em português, curto, só com o que veio no resultado, citando 2 ou 3 fontes com título + link exatamente como vieram. Nunca invente fonte nem fato. Pedido de mídia/dado específico sem API continua {"acao":"sem_api"}.\n' : '')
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
    // NOVO (Parte 2): busca na web pelo servidor (rodízio/cota/cache lá).
    if (acao.acao === 'busca') {
      const consulta = String(acao.busca || acao.query || '').slice(0, 300);
      if (!consulta.trim()) return { erro: 'faltou a "busca" (consulta) da busca na web.' };
      const r = await api('/admin/busca', { method: 'POST', body: { consulta } });
      if (!r.ok || !(r.resultados || []).length) return { erro: 'não achei resultado confiável na busca na web para isso.' };
      return {
        midias: [], alias: r.aliasUsado, okHttp: true, pequeno: false, fontes: r.resultados,
        observacao: '[Resultado busca — fontes reais da internet; responda em português, curto, só com o que está aqui, citando 2 ou 3 fontes com título + link exatamente como vieram] '
          + JSON.stringify({ resposta: r.resposta || undefined, fontes: r.resultados }),
      };
    }
    if (acao.acao !== 'proxy') return { erro: 'ação desconhecida: use "proxy", "imagem" ou "busca".' };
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
      // NOVO (fila de desejos): como a API respondeu (erro / sem dado útil).
      okHttp: r.ok,
      vazio: r.ok && !midias.length && (!dados || dados === '[]' || dados === '{}' || dados === 'null'
        || (/não (encontrado|achei)|not found|sem resultados/i.test(dados) && dados.length < 300)),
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
    const sys = montarSystem(escolherItens(reg, conversa, 14), reg.filter((i) => i.tipo !== 'ia_texto' && i.tipo !== 'ia_imagem').length, reg.some((i) => i.tipo === 'ia_imagem'), reg.some((i) => i.grupo === 'busca' || /^(tavily|serper|exa)(-|$)/.test(i.alias))); // NOVO (Parte 2)
    const prov = $('chatProv').value.trim();
    const cena = []; const midias = []; const feitas = new Set(); let legenda = '';
    // NOVO (fila de desejos): pedido não atendido no chat do painel anota
    // em segundo plano (origem painel), sem atrasar nem quebrar a resposta.
    let falhaDesejo = null; let sucessoApi = false; let fontesBusca = []; // NOVO (Parte 2): fontes pra garantir a citação
    const anotarDesejo = (motivo, tentou) => {
      const pedido = ultima && ultima.t;
      if (!pedido || anexo) return; // com anexo não anota (só texto do pedido)
      api('/admin/desejos/anotar', { method: 'POST', body: { pedido, motivo, tentou, origem: 'painel' } }).catch(() => {});
    };
    const anexo = anexoPendente; // foto/áudio que a pessoa anexou nesta pergunta
    // Sem pedido gravado: a IA traduz o pedido ao vivo pra API certa.
    const ultima = [...msgs].reverse().find((m) => m.r === 'u');
    if (ultima && /o que (voce|vc) (pode|sabe) fazer|lista(r)? (tudo|suas|as) (funcoes|capacidades|apis)/.test(norm(ultima.t))) {
      return { texto: listaCapacidades(reg), midias: [] };
    }
    for (let passo = 0; passo <= CHAT.passos; passo++) {
      const ultimo = passo === CHAT.passos;
      ind.set(passo ? 'Analisando o resultado…' : 'Pensando…');
      const body = { prompt: montarPrompt(cena, ultimo, sys), system: sys, max_tokens: 900, temperature: 0 };
      if (prov) body.provider = prov;
      // anexo vai só na 1ª chamada: quem responde é a IA multimodal (Gemini)
      if (anexo && passo === 0) body.midias = [{ tipo: anexo.tipo, mime: anexo.mime, base64: anexo.base64 }];
      let r;
      try { r = await api('/v1/ai', { method: 'POST', body }); }
      catch (e) { anotarDesejo('ia_falhou'); throw e; } // NOVO (fila de desejos)
      const acao = ultimo ? null : extrairAcao(r.text);
      if (acao && acao.acao === 'sem_api') { // NOVO (fila de desejos)
        anotarDesejo('sem_api');
        return { texto: 'Ainda não tenho uma API cadastrada pra isso. Anotei na fila de desejos (aba Desejos) pra cadastrar depois. 🙏', midias };
      }
      if (!acao) {
        const parecePedidoApi = ultima && /\b(foto|imagem|video|audio|clima|tempo|cep|dolar|euro|cambio|piada|letra|gato|cachorro|pokemon|feriado|frase|livro|serie|filme|cripto|bitcoin|bolsa|horario|youtube|musica|noticia)\b/.test(norm(ultima.t));
        if (parecePedidoApi && !anexo && !cena.length && !midias.length && passo < CHAT.passos) {
          cena.push('[Instrução] Esse pedido pede dado ou mídia de uma API cadastrada. Responda SOMENTE com o JSON da ação, escolhendo a API certa da lista e traduzindo o termo específico do usuário pro formato dela (não reuse os valores do exemplo). Não peça esclarecimento e não responda de memória.');
          continue;
        }
        if (!sucessoApi && !midias.length) { // NOVO (fila de desejos)
          if (falhaDesejo) anotarDesejo(falhaDesejo.motivo, falhaDesejo.tentou);
          else if (parecePedidoApi && cena.length) anotarDesejo('sem_api');
        }
        let textoFinal = limparResposta(r.text) || legenda || (midias.length ? 'Aqui está! ✨' : 'Não consegui concluir esse pedido.');
        // NOVO (Parte 2): resposta da busca sempre cita as fontes.
        if (fontesBusca.length) {
          const faltando = fontesBusca.slice(0, 3).filter((f) => !textoFinal.includes(f.url));
          if (faltando.length) textoFinal += '\n\nFontes:\n' + faltando.map((f) => `- [${f.titulo}](${f.url})`).join('\n');
        }
        return { texto: textoFinal, midias };
      }
      const sig = JSON.stringify([acao.acao, acao.alias, acao.path, acao.query, acao.prompt, acao.busca]); // NOVO (Parte 2)
      if (feitas.has(sig)) { cena.push('[Aviso] Você já fez essa mesma consulta. Responda ao usuário com o que já tem.'); continue; }
      feitas.add(sig);
      cena.push('[Ação] ' + JSON.stringify({ acao: acao.acao, alias: acao.alias, path: acao.path, query: acao.query, prompt: acao.prompt }));
      ind.set(acao.acao === 'imagem' ? 'Gerando a imagem…' : acao.acao === 'busca' ? 'Pesquisando na web…' : `Consultando ${acao.alias}…`); // NOVO (Parte 2)
      try {
        const ex = await executar(acao, reg);
        if (ex.erro) {
          falhaDesejo = { // NOVO (fila de desejos)
            motivo: /não existe|não cadastrad/i.test(ex.erro) ? 'sem_api'
              : /não achei/i.test(ex.erro) ? 'sem_resultado' : 'api_falhou',
            tentou: acao.alias || acao.acao,
          };
          cena.push('[Erro] ' + ex.erro); continue;
        }
        if (ex.okHttp === false) falhaDesejo = { motivo: 'api_falhou', tentou: acao.alias };
        else if (ex.vazio) falhaDesejo = { motivo: 'sem_resultado', tentou: acao.alias };
        else { sucessoApi = true; falhaDesejo = null; }
        ex.midias.forEach((m) => { if (!midias.some((x) => x.url === m.url)) midias.push(m); });
        if (ex.fontes && ex.fontes.length) fontesBusca = ex.fontes; // NOVO (Parte 2)
        if (acao.legenda) legenda = String(acao.legenda).slice(0, 300);
        cena.push(ex.observacao);
        if (ex.midias.length && ex.pequeno && (legenda || ex.soMidia)) return { texto: legenda || 'Aqui está! ✨', midias }; // atalho: mídia pronta, sem 2ª chamada à IA
      } catch (e) {
        falhaDesejo = { motivo: 'api_falhou', tentou: acao.alias || acao.acao }; // NOVO (fila de desejos)
        cena.push('[Erro] ' + e.message);
      }
    }
    if (!sucessoApi && !midias.length) anotarDesejo(falhaDesejo ? falhaDesejo.motivo : 'sem_api', falhaDesejo && falhaDesejo.tentou);
    return { texto: legenda || 'Não consegui concluir esse pedido.', midias };
  }

  // ---------- enviar, chips, limpar ----------
  async function enviarChat(textoPronto) {
    if (ocupado) return;
    const anexo = anexoPendente;
    let t = String(textoPronto || $('chatIn').value).trim();
    if (!t && !anexo) return;
    if (!t) t = anexo.tipo === 'audio' ? 'O que diz este áudio? Transcreva e responda.' : 'O que tem nesta foto? Descreva.';
    $('chatIn').value = ''; ocupado = true; $('chatBtn').disabled = true;
    adicionar({ r: 'u', t, m: anexo ? [{ tipo: anexo.tipo, url: anexo.url, nome: anexo.nome }] : undefined, ts: Date.now() });
    const ind = digitando('Pensando…');
    try {
      const res = await responder(ind);
      ind.fim(); adicionar({ r: 'a', t: res.texto, m: res.midias, ts: Date.now() });
    } catch (e) { ind.fim(); adicionar({ r: 'a', t: '⚠ ' + e.message, erro: true }, false); }
    ocupado = false; $('chatBtn').disabled = false; $('chatIn').focus();
    if (anexoPendente === anexo) { anexoPendente = null; desenharAnexo(); }
  }

  // ---------- anexar foto/áudio (NOVO 20/12/2026) ----------
  // A pessoa escolhe a foto/áudio do celular; ele vai junto da pergunta e a
  // IA multimodal cadastrada (Gemini) enxerga/ouve e responde sobre ele.
  function desenharAnexo() {
    const box = $('chatAnexo'); box.textContent = '';
    if (!anexoPendente) { box.hidden = true; return; }
    box.hidden = false;
    if (anexoPendente.tipo === 'imagem') box.appendChild(el('img', { src: anexoPendente.url, alt: 'foto anexada' }));
    else box.appendChild(el('audio', { controls: '', src: anexoPendente.url }));
    box.appendChild(el('span', { text: (anexoPendente.tipo === 'imagem' ? '🖼 ' : '🎧 ') + anexoPendente.nome }));
    box.appendChild(el('button', { type: 'button', text: '✕ tirar', onclick: () => { anexoPendente = null; desenharAnexo(); } }));
  }
  async function prepararAnexo(arquivo) {
    const ehImagem = arquivo.type.startsWith('image/');
    const ehAudio = arquivo.type.startsWith('audio/');
    if (!ehImagem && !ehAudio) { toast('Só foto ou áudio, por enquanto.'); return; }
    if (arquivo.size > 8 * 1024 * 1024) { toast('Arquivo grande demais (máx. 8 MB).'); return; }
    let blob = arquivo; let mime = arquivo.type;
    if (ehImagem) {
      // foto de celular é gigante: reduz pra no máximo 1600px (mais rápido, mesma leitura)
      try {
        const bmp = await createImageBitmap(arquivo);
        const escala = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
        if (escala < 1) {
          const c = document.createElement('canvas');
          c.width = Math.round(bmp.width * escala); c.height = Math.round(bmp.height * escala);
          c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
          blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
          mime = 'image/jpeg';
        }
      } catch { /* formato que o navegador não abriu: manda o original */ }
    }
    const base64 = await new Promise((ok, erro) => {
      const fr = new FileReader();
      fr.onload = () => ok(String(fr.result).split(',')[1] || '');
      fr.onerror = erro;
      fr.readAsDataURL(blob);
    });
    anexoPendente = { tipo: ehImagem ? 'imagem' : 'audio', mime, base64, url: 'data:' + mime + ';base64,' + base64, nome: arquivo.name || (ehImagem ? 'foto' : 'áudio') };
    desenharAnexo();
    $('chatIn').focus();
  }
  $('chatAnexar').onclick = () => $('chatArquivo').click();
  $('chatArquivo').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (f) { try { await prepararAnexo(f); } catch { toast('Não consegui ler esse arquivo.'); } }
  });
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
  // NOVO (melhoria 8): lista de backups com botão de desfazer (restaurar).
  async function carregarBackups() {
    const box = $('backupsLista');
    if (!box) return;
    box.textContent = 'Carregando...';
    try {
      const r = await api('/admin/backups?limite=50');
      box.textContent = '';
      if (r.aviso) box.appendChild(el('p', { class: 'muted small-text', text: '⚠ ' + r.aviso }));
      if (!r.backups.length) {
        box.appendChild(el('p', { class: 'muted', text: 'Nenhuma alteração guardada ainda. Quando você editar ou apagar um item, ele aparece aqui pra desfazer.' }));
        return;
      }
      const rotulo = { criado: 'foi criado', editado: 'foi editado', apagado: 'foi apagado' };
      r.backups.forEach((b) => {
        const quando = new Date(b.em).toLocaleString('pt-BR');
        const detalhe = [b.resumo && b.resumo.description, b.resumo && b.resumo.keyHint && 'chave ' + b.resumo.keyHint, b.restauradoEm && 'já restaurado'].filter(Boolean).join(' · ');
        box.appendChild(el('div', { class: 'item' },
          el('div', { class: 'head' },
            el('strong', { text: b.alias }),
            el('span', { class: 'badge', text: rotulo[b.acao] || b.acao })),
          el('div', { class: 'url', text: quando + (detalhe ? ' · ' + detalhe : '') }),
          el('div', { class: 'acts' },
            el('button', { class: 'small', text: '↩ Restaurar', onclick: async (ev) => {
              const btn = ev.target;
              if (!confirm(`Desfazer: voltar "${b.alias}" como estava antes de ${rotulo[b.acao] || b.acao}?`)) return;
              btn.disabled = true;
              try {
                const rr = await api('/admin/backups/' + encodeURIComponent(b.id) + '/restaurar', { method: 'POST' });
                toast(rr.resultado === 'removido' ? 'Desfeito: item removido' : rr.resultado === 'recriado' ? 'Desfeito: item recriado ✓' : 'Desfeito: versão anterior de volta ✓');
                carregarItens(true); carregarStats(); carregarBackups();
              } catch (e) { toast(e.message); btn.disabled = false; }
            } }))));
      });
    } catch (e) { box.textContent = ''; box.appendChild(el('p', { class: 'muted', text: 'Não consegui carregar os backups: ' + e.message })); }
  }
  $('backupsBtn').onclick = () => carregarBackups();
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b && b.dataset.tab === 'backup') carregarBackups();
  });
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

  // ---------- fila de desejos (NOVO 20/12/2026, ordem de serviço Parte 1) ----------
  const ROTULO_MOTIVO = {
    sem_api: 'sem API cadastrada', api_falhou: 'API falhou',
    sem_resultado: 'API sem resultado', ia_falhou: 'IA falhou',
  };
  async function carregarDesejos() {
    const box = $('desejosLista');
    if (!box) return;
    box.textContent = 'Carregando...';
    const q = new URLSearchParams();
    if ($('desejosMotivo').value) q.set('motivo', $('desejosMotivo').value);
    if ($('desejosOrigem').value) q.set('origem', $('desejosOrigem').value);
    if ($('desejosPeriodo').value) q.set('periodo', $('desejosPeriodo').value);
    if ($('desejosStatus').value) q.set('status', $('desejosStatus').value);
    try {
      const r = await api('/admin/desejos?' + q.toString());
      // filtro de origem se preenche sozinho com as origens que já pediram
      const sel = $('desejosOrigem'); const atual = sel.value;
      sel.textContent = '';
      sel.appendChild(el('option', { value: '', text: 'Todas' }));
      (r.origens || []).forEach((o) => sel.appendChild(el('option', { value: o, text: o })));
      sel.value = atual;
      box.textContent = '';
      if (r.aviso) box.appendChild(el('p', { class: 'muted small-text', text: '⚠ ' + r.aviso }));
      if (!r.desejos.length) {
        box.appendChild(el('p', { class: 'muted', text: 'Nenhum desejo aqui. Quando pedirem algo que a Chave Mestra não sabe fazer, aparece nesta lista. 🎉' }));
        return;
      }
      r.desejos.forEach((d) => {
        const quando = new Date(d.ultima).toLocaleString('pt-BR');
        const detalhe = [
          ROTULO_MOTIVO[d.motivo] || d.motivo,
          d.tentou && 'tentou: ' + d.tentou,
          'origem: ' + d.origem,
          'última vez: ' + quando,
          d.status !== 'aberto' && d.status,
        ].filter(Boolean).join(' · ');
        const mudar = (status, msg) => async (ev) => {
          const btn = ev.target; btn.disabled = true;
          try {
            await api('/admin/desejos/' + encodeURIComponent(d.id) + '/status', { method: 'POST', body: { status } });
            toast(msg); carregarDesejos();
          } catch (e) { toast(e.message); btn.disabled = false; }
        };
        box.appendChild(el('div', { class: 'item' },
          el('div', { class: 'head' },
            el('strong', { text: d.exemplo || d.texto }),
            el('span', { class: 'badge', text: d.vezes + (d.vezes === 1 ? ' vez' : ' vezes') })),
          el('div', { class: 'url', text: detalhe }),
          el('div', { class: 'acts' },
            el('button', { class: 'small', text: '✓ Já cadastrei', onclick: mudar('resolvido', 'Marcado como resolvido ✓') }),
            el('button', { class: 'small ghost', text: 'Ignorar', onclick: mudar('ignorado', 'Ignorado') }),
            // NOVO (Parte 2): busca de verdade e mostra até 5 resultados
            // (título + link) embaixo do desejo, pro dono escolher.
            el('button', { class: 'small ghost', text: '🔎 Procurar API grátis', onclick: async (ev) => {
              const btn = ev.target; btn.disabled = true; btn.textContent = 'Pesquisando…';
              try {
                const rr = await api('/admin/desejos/' + encodeURIComponent(d.id) + '/procurar', { method: 'POST' });
                const cartaoDesejo = btn.closest('.item');
                let caixa = cartaoDesejo.querySelector('.busca-resultados');
                if (!caixa) { caixa = el('div', { class: 'busca-resultados' }); cartaoDesejo.appendChild(caixa); }
                caixa.textContent = '';
                if (!(rr.resultados || []).length) {
                  caixa.appendChild(el('p', { class: 'muted small-text', text: rr.aviso || 'A busca não trouxe resultado agora.' }));
                } else {
                  caixa.appendChild(el('p', { class: 'muted small-text', text: `Resultados para "${rr.consulta}" — toque pra abrir e, se servir, cadastre e marque "Já cadastrei":` }));
                  rr.resultados.forEach((f) => caixa.appendChild(el('p', { class: 'small-text' },
                    el('a', { href: f.url, target: '_blank', rel: 'noopener', text: f.titulo }))));
                }
              } catch (e) { toast(e.message); }
              btn.disabled = false; btn.textContent = '🔎 Procurar API grátis';
            } }))));
      });
    } catch (e) { box.textContent = ''; box.appendChild(el('p', { class: 'muted', text: 'Não consegui carregar os desejos: ' + e.message })); }
  }
  $('desejosBtn').onclick = () => carregarDesejos();
  ['desejosMotivo', 'desejosOrigem', 'desejosPeriodo', 'desejosStatus']
    .forEach((id) => $(id).addEventListener('change', () => carregarDesejos()));
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b && b.dataset.tab === 'desejos') carregarDesejos();
  });

  // ---------- painel de projetos (NOVO 25/12/2026) ----------
  // Um cartão por projeto, só com dado real que a Casa devolve em
  // GET /admin/projetos. Sem chamada registrada com nome, o cartão diz
  // isso — nada de número fingido.
  const SITUACAO_PROJETO = {
    chamando: '🟢 chamando a Casa',
    'aguardando-primeira-chamada': '🟡 chave-filha pronta, aguardando a primeira chamada com nome',
    'aguardando-chave-propria': '⏳ aguardando chave própria (ainda entra com a Chave Mestra)',
    'espaco-guardado': 'espaço guardado pro próximo projeto',
  };
  function tempoLegivel(ms) {
    if (ms === null || ms === undefined) return '—';
    return ms >= 1000 ? (ms / 1000).toFixed(1).replace('.', ',') + 's' : ms + 'ms';
  }
  async function carregarProjetos() {
    const box = $('projetosLista');
    if (!box) return;
    box.textContent = 'Carregando...';
    try {
      const r = await api('/admin/projetos');
      box.textContent = '';
      if (r.aviso) box.appendChild(el('p', { class: 'muted small-text', text: '⚠ ' + r.aviso }));
      (r.projetos || []).forEach((p) => {
        const linhas = [
          // NOVO (28/12/2026): batimento 🟢🟡🔴 com o motivo real
          p.batimento ? p.batimento.rotulo + ' — ' + p.batimento.motivo : (SITUACAO_PROJETO[p.situacao] || p.situacao),
          SITUACAO_PROJETO[p.situacao] || p.situacao,
          'Chamadas hoje: ' + p.chamadasHoje + ' · erros hoje: ' + p.errosHoje + ' · tempo médio hoje: ' + tempoLegivel(p.tempoMedioMsHoje),
          p.ultimaChamada
            ? 'Última chamada: ' + new Date(p.ultimaChamada).toLocaleString('pt-BR') + (p.ultimaIa ? ' · IA: ' + p.ultimaIa : '')
            : 'Última chamada: ainda nenhuma registrada com o nome dele',
        ];
        box.appendChild(el('div', { class: 'item projeto' },
          el('div', { class: 'head' },
            el('strong', { text: p.icone + ' ' + p.nome }),
            el('span', { class: 'sinal sinal-' + ((p.batimento && p.batimento.sinal) || 'amarelo'), text: '●' }),
            el('span', { class: 'badge', text: p.chaveFilha ? 'chave-filha' : 'sem chave-filha ainda' })),
          linhas.map((l) => el('div', { class: 'url', text: l }))));
      });
      if (r.proximoProjeto) {
        box.appendChild(el('div', { class: 'item projeto proximo' },
          el('div', { class: 'head' }, el('strong', { text: r.proximoProjeto.icone + ' ' + r.proximoProjeto.nome })),
          el('div', { class: 'url', text: SITUACAO_PROJETO[r.proximoProjeto.situacao] || '' }),
          el('div', { class: 'url', text: r.proximoProjeto.comoNasce || '' })));
      }
      const rodape = [];
      if (r.chamadasDoDonoHoje) rodape.push('Suas chamadas hoje (painel/testes, e o Bot por enquanto): ' + r.chamadasDoDonoHoje);
      if (r.chamadasSemNomeHoje) rodape.push('Chamadas de hoje de antes do painel, sem nome guardado: ' + r.chamadasSemNomeHoje + ' (não atribuídas a ninguém)');
      if (rodape.length) box.appendChild(el('p', { class: 'muted small-text', text: rodape.join(' · ') }));
    } catch (e) { box.textContent = ''; box.appendChild(el('p', { class: 'muted', text: 'Não consegui carregar os projetos: ' + e.message })); }
  }
  if ($('projetosBtn')) $('projetosBtn').onclick = () => carregarProjetos();
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b && b.dataset.tab === 'projetos') carregarProjetos();
  });


  // ---------- logs ao vivo (NOVO 28/12/2026) ----------
  // Erros e avisos da Casa com hora/minuto, 24h, atualizando sozinho
  // a cada 10s com a aba aberta. Dado real de GET /admin/logs.
  let logsSoErros = false;
  let logsTimer = null;
  function horaLog(iso) {
    const d = new Date(iso);
    const hoje = new Date();
    const mesmoDia = d.getDate() === hoje.getDate() && d.getMonth() === hoje.getMonth();
    return (mesmoDia ? '' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' ')
      + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  async function carregarLogs() {
    const box = $('logsLista');
    if (!box) return;
    try {
      const r = await api('/admin/logs?horas=24&limite=300');
      $('logsResumo').textContent = r.total + ' linha(s) em 24h · ' + r.erros + ' erro(s) · ' + r.avisos + ' aviso(s)'
        + (r.aviso ? ' · ⚠ ' + r.aviso : '');
      box.textContent = '';
      const linhas = (r.logs || []).filter((l) => !logsSoErros || l.nivel === 'erro');
      if (!linhas.length) {
        box.appendChild(el('p', { class: 'muted', text: logsSoErros ? 'Nenhum erro nas últimas 24 horas. 🎉' : 'Nada por aqui nas últimas 24 horas. Casa quietinha. 🎉' }));
        return;
      }
      linhas.forEach((l) => {
        box.appendChild(el('div', { class: 'item loglinha log-' + l.nivel },
          el('div', { class: 'head' },
            el('strong', { text: (l.nivel === 'erro' ? '🔴 ' : '🟡 ') + horaLog(l.em) }),
            el('span', { class: 'badge', text: l.origem || 'casa' })),
          el('div', { class: 'url', text: l.mensagem })));
      });
    } catch (e) {
      box.textContent = '';
      box.appendChild(el('p', { class: 'muted', text: 'Não consegui carregar os logs: ' + e.message }));
    }
  }
  function logsAoVivo(ligar) {
    if (logsTimer) { clearInterval(logsTimer); logsTimer = null; }
    if (ligar) logsTimer = setInterval(() => { if (!$('tab-logs').hidden) carregarLogs(); }, 10000);
  }
  if ($('logsBtn')) $('logsBtn').onclick = () => carregarLogs();
  if ($('logsFiltro')) $('logsFiltro').onclick = () => {
    logsSoErros = !logsSoErros;
    $('logsFiltro').textContent = logsSoErros ? 'Mostrando: só erros' : 'Mostrando: tudo';
    carregarLogs();
  };
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    if (b.dataset.tab === 'logs') { carregarLogs(); logsAoVivo(true); } else logsAoVivo(false);
    // Batimento dos projetos também se renova sozinho com a aba aberta
    if (b.dataset.tab === 'projetos') {
      if (window.__batTimer) clearInterval(window.__batTimer);
      window.__batTimer = setInterval(() => { if (!$('tab-projetos').hidden) carregarProjetos(); }, 15000);
    } else if (window.__batTimer) { clearInterval(window.__batTimer); window.__batTimer = null; }
  });

  // ---------- vigia de memória (NOVO 29/12/2026) ----------
  // Linha no painel de logs: uso atual contra os 512 MB, pico desde
  // que ligou e trabalho pesado rodando/na fila. Dado real de
  // GET /admin/memoria, renovando junto com os logs.
  async function carregarMemoriaPainel() {
    const box = $('memoriaResumo');
    if (!box) return;
    try {
      const r = await api('/admin/memoria');
      const m = r.memoria || {};
      const atual = m.atual || {};
      const pico = m.picoDesdeQueLigou || {};
      const pesado = m.pesado || {};
      const sinal = atual.rssMb >= 400 ? '🔴' : (atual.rssMb >= 320 ? '🟡' : '🟢');
      box.textContent = sinal + ' Memória: ' + atual.rssMb + ' MB de ' + m.limiteMb + ' MB'
        + ' · pico ' + pico.rssMb + ' MB às ' + horaLog(pico.em)
        + ' · pesado: ' + (pesado.rodando || 'nenhum')
        + ((pesado.naFila || []).length ? ' · fila: ' + pesado.naFila.join(', ') : '')
        + ' · cache ' + Math.round((r.cache.bytes || 0) / 1048576 * 10) / 10 + '/'
        + Math.round((r.cache.maxBytes || 0) / 1048576) + ' MB';
    } catch (e) {
      box.textContent = 'Memória: não consegui ler agora (' + e.message + ')';
    }
  }
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b && b.dataset.tab === 'logs') {
      carregarMemoriaPainel();
      if (window.__memTimer) clearInterval(window.__memTimer);
      window.__memTimer = setInterval(() => { if (!$('tab-logs').hidden) carregarMemoriaPainel(); }, 10000);
    } else if (window.__memTimer) { clearInterval(window.__memTimer); window.__memTimer = null; }
  });
  if ($('logsBtn')) $('logsBtn').addEventListener('click', () => carregarMemoriaPainel());


  // ---------- Diamante Black (NOVO 29/12/2026) ----------
  // Aba da memoria viva Fase 1: conversar, ensinar, corrigir e listar
  // pela porta protegida da Casa, reaproveitando a chave ja digitada
  // (api() manda x-master-key). Botao trava enquanto chama, pra toque
  // duplo nao ensinar nem gastar cerebro duas vezes. Texto guardado
  // entra na tela so via textContent (el), nunca como HTML.
  function dbData(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString('pt-BR', { timeZone: 'America/Bahia', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  // NOVO (30/12/2026, pedido do dono): marcador de espaco do
  // MongoDB — barra fina + uma linha, so numeros, carrega sozinho.
  async function dbMarcador() {
    const box = $('dbMarcador'); if (!box) return;
    try {
      const r = await api('/admin/diamante-black/marcador');
      const cores = { verde: '#2e9e5b', amarelo: '#d9a400', vermelho: '#c0392b' };
      const bolinha = { verde: '🟢', amarelo: '🟡', vermelho: '🔴' };
      box.textContent = '';
      const trilho = el('div', { style: 'height:6px;border-radius:3px;background:rgba(128,128,128,.3);overflow:hidden;margin:6px 0 4px' });
      trilho.appendChild(el('div', { style: 'height:100%;width:' + Math.max(1, r.percentual) + '%;background:' + (cores[r.cor] || cores.verde) }));
      box.appendChild(trilho);
      box.appendChild(el('div', { class: 'muted small-text', text: (bolinha[r.cor] || '🟢') + ' Armário: ' + r.usado + ' de ' + r.limite + ' (' + String(r.percentual).replace('.', ',') + '%) · livre ' + r.livre + ' · ' + r.documentos + ' documentos · ' + r.pedacos + ' pedaços' }));
    } catch (e) {
      box.textContent = '';
      box.appendChild(el('div', { class: 'muted small-text', text: 'Marcador do armário indisponível agora.' }));
    }
  }
  async function dbListar() {
    const box = $('dbLista');
    if (!box) return;
    try {
      const r = await api('/admin/diamante-black/memoria');
      box.textContent = '';
      const sel = $('dbCorrigirId');
      if (sel) {
        sel.textContent = '';
        sel.appendChild(el('option', { value: '', text: (r.memorias || []).length ? '— escolhe a memória —' : '— nenhuma memória ainda —' }));
      }
      if (!(r.memorias || []).length) {
        box.appendChild(el('p', { class: 'muted', text: 'Nenhuma memória guardada ainda. Ensina a primeira aí em cima, pai.' }));
        return;
      }
      r.memorias.forEach((m) => {
        if (sel) sel.appendChild(el('option', { value: m.id, text: m.titulo }));
        box.appendChild(el('div', { class: 'item db-item' },
          el('div', { class: 'head' },
            el('strong', { text: m.titulo }),
            el('span', { class: 'badge', text: m.nivel + ' · v' + (m.versao || 1) })),
          el('div', { class: 'url db-texto', text: m.texto }),
          el('div', { class: 'muted small-text', text: (m.fonte || '') + ' · ' + dbData(m.data) + ((m.etiquetas || []).length ? ' · ' + m.etiquetas.join(', ') : '') })));
      });
    } catch (e) {
      box.textContent = '';
      box.appendChild(el('p', { class: 'muted', text: 'Não consegui listar a memória: ' + e.message }));
    }
  }
  if ($('dbConversarBtn')) $('dbConversarBtn').onclick = async () => {
    const btn = $('dbConversarBtn');
    const mensagem = $('dbMensagem').value.trim();
    const fotoArquivo = $('dbFoto') && $('dbFoto').files && $('dbFoto').files[0];
    if (!mensagem && !fotoArquivo) return;
    busy(btn, true, fotoArquivo ? 'Olhando a foto...' : 'Pensando...');
    $('dbMensagem').value = ''; // limpa a caixa ao enviar, sem ficar travada
    try {
      // NOVO (30/12/2026): foto anexada vai junto (visao Gemini).
      let imagem;
      if (fotoArquivo) {
        imagem = await new Promise((resolve, reject) => {
          const leitor = new FileReader();
          leitor.onload = () => resolve(String(leitor.result));
          leitor.onerror = () => reject(new Error('Não consegui ler a foto no celular.'));
          leitor.readAsDataURL(fotoArquivo);
        });
      }
      const r = await api('/admin/diamante-black/conversar', { method: 'POST', body: { mensagem: mensagem || 'O que você vê nessa foto?', imagem } });
      if ($('dbFoto')) $('dbFoto').value = '';
      const box = $('dbResposta');
      box.textContent = '';
      box.appendChild(el('div', { class: 'db-fala', text: r.resposta }));
      box.appendChild(el('div', { class: 'muted small-text', text: 'cérebro: ' + (r.cerebro || '-') + ' · memórias usadas: ' + ((r.memorias_usadas || []).length) + ' · pedaços: ' + ((r.pedacos_usados || []).length) + ' · regras: ' + (r.regras_usadas || 0) + (r.aprendizado ? ' · aprendeu na conversa (' + r.aprendizado.tipo + ')' : '') + (r.foto_recebida ? ' · viu a foto 📷' : '') + (r.pesquisa && r.pesquisa.estado === 'ok' ? ' · pesquisou na internet 🔎 ' + ((r.pesquisa.fontes || []).length) + ' fontes' : '') }));
    } catch (e) {
      if (!$('dbMensagem').value) $('dbMensagem').value = mensagem; // se falhar, devolve o texto
      toast(e.message);
    } finally { busy(btn, false); }
  };
  if ($('dbEnsinarBtn')) $('dbEnsinarBtn').onclick = async () => {
    const btn = $('dbEnsinarBtn');
    busy(btn, true, 'Guardando...');
    try {
      const etiquetas = $('dbEtiquetas').value.split(',').map((s) => s.trim()).filter(Boolean);
      const r = await api('/admin/diamante-black/ensinar', { method: 'POST', body: {
        titulo: $('dbTitulo').value.trim(),
        texto: $('dbTexto').value.trim(),
        etiquetas,
        nivel: $('dbNivel').value,
      } });
      $('dbEnsinarMsg').textContent = r.recado || 'Guardado.';
      $('dbTitulo').value = ''; $('dbTexto').value = ''; $('dbEtiquetas').value = '';
      dbListar();
    } catch (e) { $('dbEnsinarMsg').textContent = e.message; } finally { busy(btn, false); }
  };
  if ($('dbCorrigirBtn')) $('dbCorrigirBtn').onclick = async () => {
    const btn = $('dbCorrigirBtn');
    busy(btn, true, 'Corrigindo...');
    try {
      const r = await api('/admin/diamante-black/corrigir', { method: 'POST', body: {
        id: $('dbCorrigirId').value || undefined,
        textoCerto: $('dbTextoCerto').value.trim() || undefined,
        quando: $('dbQuando').value.trim() || undefined,
        faca: $('dbFaca').value.trim() || undefined,
      } });
      $('dbCorrigirMsg').textContent = r.recado || 'Corrigido.';
      $('dbTextoCerto').value = ''; $('dbQuando').value = ''; $('dbFaca').value = '';
      dbListar();
    } catch (e) { $('dbCorrigirMsg').textContent = e.message; } finally { busy(btn, false); }
  };

  // NOVO Fase 3: Alimentar PDF/TXT/textao + lista de documentos.
  async function dbDocumentos() {
    const box = $('dbDocumentos'); if (!box) return;
    try {
      const r = await api('/admin/diamante-black/documentos');
      box.textContent = '';
      if (!(r.documentos || []).length) { box.appendChild(el('p', { class: 'muted small-text', text: 'Nenhum documento guardado ainda.' })); return; }
      r.documentos.forEach((d) => box.appendChild(el('div', { class: 'item db-item' },
        el('div', { class: 'head' }, el('strong', { text: d.titulo }), el('span', { class: 'badge', text: d.nivel + ' · ' + d.pedacos + ' pedaços' })),
        el('div', { class: 'muted small-text', text: (d.fonte || '') + ' · ' + d.caracteres + ' caracteres · ' + dbData(d.data) }),
        // NOVO (30/12/2026, pedido do dono): excluir documento com
        // confirmacao na tela, mostrando titulo e pedacos.
        el('button', { class: 'small danger', text: 'Excluir', onclick: async (ev) => {
          if (!confirm('Excluir "' + d.titulo + '" e os ' + d.pedacos + ' pedaços dele do MongoDB? Não tem desfazer.')) return;
          const btn = ev.currentTarget; busy(btn, true, 'Excluindo...');
          try {
            const rr = await api('/admin/diamante-black/documentos/excluir', { method: 'POST', body: { id: d.id, confirmar: true } });
            $('dbAlimentarMsg').textContent = rr.recado || 'Excluído.';
            dbDocumentos(); dbMarcador();
          } catch (e) { $('dbAlimentarMsg').textContent = e.message; busy(btn, false); }
        } }))));
    } catch (e) { box.textContent = ''; box.appendChild(el('p', { class: 'muted small-text', text: 'Não consegui listar documentos: ' + e.message })); }
  }
  function arquivoBase64(file) {
    return new Promise((resolve, reject) => {
      const leitor = new FileReader();
      leitor.onload = () => resolve(String(leitor.result).split(',')[1] || '');
      leitor.onerror = () => reject(new Error('Não consegui ler o arquivo no celular.'));
      leitor.readAsDataURL(file);
    });
  }
  // NOVO (30/12/2026, ordem do dono): alimentar SEM teto de
  // caracteres. O Poco manda em fatias de 384 KB, a Casa junta no
  // disco e grava em lotes no MongoDB. Livro inteiro, sem corte.
  function bytesBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 32768) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    }
    return btoa(bin);
  }
  async function dbAlimentarEmFatias(bytes, meta, msg) {
    const inicio = await api('/admin/diamante-black/alimentar/iniciar', { method: 'POST', body: meta });
    const fatia = inicio.parte_bytes || 384 * 1024;
    const total = Math.max(1, Math.ceil(bytes.length / fatia));
    for (let ordem = 0; ordem < total; ordem++) {
      const parte = bytes.subarray(ordem * fatia, (ordem + 1) * fatia);
      await api('/admin/diamante-black/alimentar/parte', { method: 'POST', body: { upload_id: inicio.upload_id, ordem, base64: bytesBase64(parte) } });
      if (msg) msg.textContent = 'Mandando em fatias: ' + (ordem + 1) + '/' + total + '...';
    }
    if (msg) msg.textContent = 'Guardando os pedaços no MongoDB...';
    return api('/admin/diamante-black/alimentar/finalizar', { method: 'POST', body: { upload_id: inicio.upload_id } });
  }
  // NOVO (31/12/2026, pedido do dono): escolheu o arquivo, a tela
  // identifica sozinha e preenche titulo e etiquetas na hora, sem o
  // pai digitar. Mesma regra de titulo da Casa (nome do arquivo limpo).
  // Trocar de arquivo troca os dados: nada do livro anterior fica.
  function dbTituloDoArquivo(nome) {
    const limpo = String(nome || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/\(\d+\)/g, ' ')
      .replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!limpo) return '';
    const minusculas = new Set(['e', 'de', 'do', 'da', 'dos', 'das', 'o', 'a', 'os', 'as']);
    return limpo.split(' ').map((p, i) => minusculas.has(p.toLowerCase()) && i > 0 ? p.toLowerCase() : p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
  }
  function dbEtiquetasDoArquivo(nome) {
    const ext = (String(nome || '').match(/\.([a-z0-9]{2,5})$/i) || [])[1];
    const formato = ext ? ext.toLowerCase() : '';
    const palavras = dbTituloDoArquivo(nome).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().split(/[^a-z0-9]+/)
      .filter((p) => p.length >= 3 && !['livro', 'pdf', 'txt', 'md', 'json', 'csv'].includes(p));
    const etiquetas = [];
    if (formato === 'pdf') etiquetas.push('livro');
    palavras.slice(0, 4).forEach((p) => { if (!etiquetas.includes(p)) etiquetas.push(p); });
    if (formato && formato !== 'pdf' && !etiquetas.includes(formato)) etiquetas.push(formato);
    return etiquetas;
  }
  if ($('dbAlimArquivo')) $('dbAlimArquivo').onchange = () => {
    const arquivo = $('dbAlimArquivo').files && $('dbAlimArquivo').files[0];
    if (!arquivo) return;
    const titulo = dbTituloDoArquivo(arquivo.name);
    if (titulo) $('dbAlimTitulo').value = titulo;
    const etiquetas = dbEtiquetasDoArquivo(arquivo.name);
    if (etiquetas.length) $('dbAlimEtiquetas').value = etiquetas.join(', ');
    $('dbAlimentarMsg').textContent = 'Identifiquei: ' + (titulo || arquivo.name) + '. Confere e toca Alimentar.';
  };
  if ($('dbAlimentarBtn')) $('dbAlimentarBtn').onclick = async () => {
    const btn = $('dbAlimentarBtn'); busy(btn, true, 'Guardando...');
    try {
      const arquivo = $('dbAlimArquivo').files && $('dbAlimArquivo').files[0];
      const texto = $('dbAlimTexto').value.trim();
      const meta = {
        // NOVO (30/12/2026): titulo vazio vai vazio; a Casa nasce o
        // titulo do nome do arquivo/conteudo, sem nome trocado.
        titulo: $('dbAlimTitulo').value.trim(),
        etiquetas: $('dbAlimEtiquetas').value.split(',').map((x) => x.trim()).filter(Boolean),
        nivel: $('dbAlimNivel').value,
      };
      let bytes;
      if (arquivo && !texto) {
        meta.nome = arquivo.name; meta.tipo = arquivo.type;
        bytes = new Uint8Array(await arquivo.arrayBuffer());
      } else if (texto) {
        meta.ehTextao = true;
        bytes = new TextEncoder().encode(texto);
      } else {
        throw new Error('Escolhe um PDF/TXT ou cola o textão primeiro.');
      }
      const r = await dbAlimentarEmFatias(bytes, meta, $('dbAlimentarMsg'));
      $('dbAlimentarMsg').textContent = r.recado || 'Guardado.';
      // NOVO (30/12/2026): sucesso limpa titulo/texto/etiquetas/
      // arquivo sozinho, pro proximo livro nao nascer com nome nem
      // etiqueta do anterior (a zebra da Odisseia). Erro mantem tudo:
      // esta limpeza so roda depois do guardar dar certo.
      $('dbAlimTexto').value = ''; $('dbAlimArquivo').value = '';
      $('dbAlimTitulo').value = ''; $('dbAlimEtiquetas').value = '';
      dbDocumentos(); dbMarcador();
    } catch (e) { $('dbAlimentarMsg').textContent = e.message; } finally { busy(btn, false); }
  };
  if ($('dbListarBtn')) $('dbListarBtn').onclick = () => dbListar();
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b && b.dataset.tab === 'diamante-black') { dbMarcador(); dbListar(); dbDocumentos(); }
  });

  function carregarTudo() { carregarItens(true).catch((e) => toast(e.message)); carregarStats(); }

  // entrada automática se a aba já tinha sessão
  if (KEY) api('/admin/ping').then(() => { show(true); carregarTudo(); }).catch(() => show(false)); else show(false);
})();
