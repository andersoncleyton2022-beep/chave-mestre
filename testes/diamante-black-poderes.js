'use strict';
// Teste poderes Diamante Black (30/12/2026): pesquisa + visao, sem rede.
const assert = require('assert');
const { querPesquisaWeb, pesquisarNaInternet, normalizarFoto, normalizarAudio } = require('../lib/diamante-black-poderes'); // NOVO 31/12 ouvido
const { MemoriaDiamanteBlack, colecaoLocal } = require('../lib/diamante-black-memoria');
const { criarHandlers } = require('../routes/diamante-black');
(async () => {
  let n = 0; const ok = (nome) => { n += 1; console.log('ok', n, '-', nome); };
  assert.strictEqual(querPesquisaWeb('pesquisa na internet quem ganhou ontem'), true);
  assert.strictEqual(querPesquisaWeb('quem é Ulisses na Odisseia?'), false);
  assert.strictEqual(querPesquisaWeb('me manda uma foto de gato'), false); ok('trava pesquisa: pede sim, papo e midia nao');
  const foto = normalizarFoto({ imagem: 'data:image/jpeg;base64,' + Buffer.from('foto-teste').toString('base64') });
  assert.strictEqual(foto.length, 1); assert.strictEqual(foto[0].tipo, 'imagem');
  assert.strictEqual(normalizarFoto({ imagem: 'https://exemplo/foto.jpg' }).length, 0); ok('foto dataUri entra, URL de fora nao');
  const memoria = new MemoriaDiamanteBlack({ memorias: colecaoLocal(), regras: colecaoLocal(), conversas: colecaoLocal(), documentos: colecaoLocal(), pedacos: colecaoLocal() });
  let viuMidias = null; let promptViu = '';
  const handlers = criarHandlers({
    memoria,
    verificarChave: async () => ({ ok: true, nivel: 'so_pai', quem: 'pai' }),
    chamarCerebro: async ({ prompt, midias }) => { promptViu = prompt; viuMidias = midias; return { texto: 'resposta poderes', provider: 'teste' }; },
    buscarInternet: async (consulta) => ({ ok: true, aliasUsado: 'tavily', resposta: 'Resumo real.',
      resultados: [{ titulo: 'Fonte Real', url: 'https://exemplo.test/materia', resumo: 'Trecho real da materia.' }] }),
  });
  const chamar = async (body) => { let corpo; const res = { status(c) { this.c = c; return this; }, json(b) { corpo = b; return this; } };
    await handlers.conversar({ headers: {}, body }, res); return corpo; };
  const r1 = await chamar({ mensagem: 'pesquisa na internet a noticia de hoje' });
  assert.strictEqual(r1.pesquisa.estado, 'ok'); assert.strictEqual(r1.pesquisa.fontes.length, 1);
  assert.ok(promptViu.includes('https://exemplo.test/materia')); ok('pesquisa fonte real no prompt e na resposta');
  const r2 = await chamar({ mensagem: 'o que tem nessa foto?', imagem: 'data:image/png;base64,' + Buffer.from('png-teste').toString('base64') });
  assert.strictEqual(r2.foto_recebida, true); assert.strictEqual(viuMidias.length, 1);
  assert.ok(promptViu.includes('FOTO ANEXADA')); ok('foto chega no cerebro multimodal');
  const r3 = await chamar({ mensagem: 'oi filho' });
  assert.strictEqual(r3.pesquisa.estado, 'nao-pedida'); assert.strictEqual(r3.foto_recebida, false); ok('papo normal nao gasta busca');
  const sem = await pesquisarNaInternet('pesquisa na internet x', { buscar: async () => ({ ok: false, motivo: 'sem_resultado', resultados: [] }) });
  assert.strictEqual(sem.estado, 'sem-resultado'); ok('sem resultado honesto');
  // NOVO (31/12/2026): ouvido — audio ogg/opus do WhatsApp entra,
  // URL/invalido nao, e audio_recebido so true se o cerebro ouviu.
  const audioB64 = Buffer.alloc(300, 7).toString('base64');
  const aud = normalizarAudio({ audio: 'data:audio/ogg;codecs=opus;base64,' + audioB64 });
  assert.strictEqual(aud.length, 1); assert.strictEqual(aud[0].tipo, 'audio'); assert.strictEqual(aud[0].mime, 'audio/ogg');
  assert.strictEqual(normalizarAudio({ audio: 'https://exemplo/audio.ogg' }).length, 0);
  assert.strictEqual(normalizarAudio({ audio: 'data:text/plain;base64,' + audioB64 }).length, 0); ok('audio ogg entra, URL e mime errado nao');
  let timeoutViu = null;
  const handlersAudio = criarHandlers({ memoria,
    verificarChave: async () => ({ ok: true, nivel: 'so_pai', quem: 'pai' }),
    chamarCerebro: async ({ prompt, midias, timeoutMs }) => { promptViu = prompt; viuMidias = midias; timeoutViu = timeoutMs; return { texto: 'ouvi: oi filho', provider: 'gemini-teste' }; } });
  const chamarAudio = async (body) => { let corpo; const res = { status(c) { this.c = c; return this; }, json(b) { corpo = b; return this; } };
    await handlersAudio.conversar({ headers: {}, body }, res); return corpo; };
  const rAud = await chamarAudio({ mensagem: 'responde esse audio', nivel: 'so_pai', audio: 'data:audio/ogg;base64,' + audioB64 });
  assert.strictEqual(rAud.audio_recebido, true); assert.strictEqual(rAud.audio_estado, 'ouvido');
  assert.strictEqual(viuMidias[0].tipo, 'audio'); assert.strictEqual(timeoutViu, 20000);
  assert.ok(promptViu.includes('AUDIO ANEXADO')); ok('audio chega no cerebro, 20s, audio_recebido true real');
  const handlersFalha = criarHandlers({ memoria,
    verificarChave: async () => ({ ok: true, nivel: 'so_pai', quem: 'pai' }),
    chamarCerebro: async () => { throw new Error('gemini bufou'); } });
  let corpoFalha; const resFalha = { status(c) { this.c = c; return this; }, json(b) { corpoFalha = b; return this; } };
  await handlersFalha.conversar({ headers: {}, body: { mensagem: 'responde esse audio', audio: 'data:audio/ogg;base64,' + audioB64 } }, resFalha);
  assert.strictEqual(corpoFalha.audio_recebido, false); assert.strictEqual(corpoFalha.audio_estado, 'falhou'); ok('cerebro falhou: audio_recebido false, sem fingir');
  const rInv = await chamarAudio({ mensagem: 'oi', audio: 'data:text/plain;base64,' + audioB64 });
  assert.strictEqual(rInv.audio_recebido, false); assert.strictEqual(rInv.audio_estado, 'invalido'); ok('audio invalido: false honesto');
  const rSem = await chamarAudio({ mensagem: 'oi filho' });
  assert.strictEqual(rSem.audio_recebido, false); assert.strictEqual(rSem.audio_estado, 'nao-veio'); ok('sem audio: conversa normal igual');
  console.log('PODERES', n + '/' + n);
})().catch((e) => { console.error(e); process.exit(1); });
