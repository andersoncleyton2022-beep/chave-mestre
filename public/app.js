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

  // ---------- chat ----------
  const hist = [];
  function bolha(cls, txt) { const b = el('div', { class: 'bub ' + cls, text: txt }); $('chatLog').appendChild(b); $('chatLog').scrollTop = 1e9; return b; }
  async function enviarChat() {
    const t = $('chatIn').value.trim(); if (!t) return;
    $('chatIn').value = ''; bolha('u', t); hist.push(['Usuário', t]);
    const espera = bolha('a', '...'); $('chatBtn').disabled = true;
    try {
      let regs = '';
      try {
        const r = await fetch('/v1/registry', { headers: { 'x-master-key': KEY } }); const j = await r.json();
        regs = (j.itens || []).slice(0, 60).map((i) => `- ${i.alias} (${i.tipo}${i.grupo ? ', grupo ' + i.grupo : ''}): ${i.descricao || i.url}`).join('\n');
      } catch { /* segue sem a lista */ }
      const system = 'Você é o assistente do painel "Chave Mestra", um hub que guarda APIs, chaves e URLs e as expõe por uma única chave. Ajude a organizar links, escolher tipos/grupos e tirar dúvidas. Responda em português do Brasil, curto e direto. Nunca peça nem repita chaves secretas. Itens cadastrados:\n' + (regs || '(nenhum ainda)');
      const prompt = hist.slice(-8).map(([q, m]) => `${q}: ${m}`).join('\n') + '\nAssistente:';
      const body = { prompt, system, max_tokens: 600 };
      const prov = $('chatProv').value.trim(); if (prov) body.provider = prov;
      const r = await api('/v1/ai', { method: 'POST', body });
      espera.textContent = r.text; hist.push(['Assistente', r.text]);
    } catch (e) { espera.textContent = '⚠ ' + e.message; }
    $('chatBtn').disabled = false;
  }
  $('chatBtn').onclick = enviarChat;
  $('chatIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') enviarChat(); });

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
