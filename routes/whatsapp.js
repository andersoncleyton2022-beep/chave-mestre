// Webhook da API oficial do WhatsApp (Meta): mensagem que chega no número
// vai pra Chave Mestra (responderChat, IA traduz ao vivo) e a resposta
// volta pelo mesmo número. Token e Phone Number ID ficam no item
// "whatsapp-meta" do painel (chave criptografada no MongoDB).
const express = require('express');
const store = require('../lib/store');
const { responderChat } = require('../lib/chat');
// HISTÓRICO (NOVO 20/12/2026, melhoria 3): marca a origem desta porta para o
// registro de chamadas saber que quem chamou foi o webhook do WhatsApp.
const historico = require('../lib/historico');

const router = express.Router();
const VERIFY = process.env.WHATSAPP_VERIFY_TOKEN || 'diamanteblack-chave-mestra';

function conf() {
  const it = store.get('whatsapp-meta');
  if (!it || !it.apiKey) return null;
  const m = String(it.description || '').match(/phone-id:(\d+)/);
  return { token: it.apiKey, phoneId: m ? m[1] : '' };
}

router.get('/', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === VERIFY) return res.status(200).send(String(challenge || ''));
  return res.sendStatus(403);
});

function normalizar(para) {
  const n = String(para).replace(/\D/g, '');
  // Brasil: Meta entrega sem o 9 (55+DDD+8 digitos); a lista aprovada tem o 9
  if (/^55\d{2}[6-9]\d{7}$/.test(n)) return n.slice(0, 4) + '9' + n.slice(4);
  return n;
}
async function enviar(para, texto) {
  para = normalizar(para);
  const c = conf(); if (!c || !c.phoneId) return;
  await fetch(`https://graph.facebook.com/v21.0/${c.phoneId}/messages`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + c.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: para, type: 'text', text: { body: String(texto).slice(0, 4000) } }),
  });
}

let ultimoEvento = null;
router.get('/status', (req, res) => res.json({ ultimoEvento }));
router.post('/', async (req, res) => {
  ultimoEvento = { em: new Date().toISOString(), corpo: JSON.stringify(req.body || {}).slice(0, 1500) };
  res.sendStatus(200); // Meta exige resposta rápida; o trabalho segue depois
  try {
    const value = req.body && req.body.entry && req.body.entry[0] && req.body.entry[0].changes && req.body.entry[0].changes[0] && req.body.entry[0].changes[0].value;
    const msg = value && value.messages && value.messages[0];
    if (!msg || !msg.from) return;
    const texto = (msg.text && msg.text.body) || '';
    if (!texto) { await enviar(msg.from, 'Manda em texto que eu respondo! 🙂'); return; }
    // HISTÓRICO: mesma chamada de baixo, só que com a origem marcada
    await historico.comContexto({ porta: '/webhook/whatsapp', metodo: 'POST' }, async () => {
      const r2 = await responderChat(texto, { origem: 'WhatsApp (Meta)' }); // NOVO (fila de desejos): origem
      await enviar(msg.from, r2.text || 'Não consegui concluir esse pedido.');
    });
    return;
    const r = await responderChat(texto, {});
    await enviar(msg.from, r.text || 'Não consegui concluir esse pedido.');
  } catch (e) { /* sem derrubar o webhook */ }
});

module.exports = router;
