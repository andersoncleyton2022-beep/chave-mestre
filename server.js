'use strict';
// CHAVE MESTRA — gateway central de APIs, IAs e URLs.
const path = require('path');
const express = require('express');
const cfg = require('./lib/config');

if (!cfg.MASTER_KEY || cfg.MASTER_KEY.length < 16) {
  console.error('ERRO: defina a variável MASTER_KEY com pelo menos 16 caracteres (veja o README).');
  process.exit(1);
}

const store = require('./lib/store');
const { ApiError } = require('./lib/errors');
const { requireApi, requireMaster } = require('./middleware/auth');
const rateLimit = require('./middleware/ratelimit');
const diag = require('./middleware/diag');
// NOVO (28/12/2026): painel de logs ao vivo — escuta console.error/warn
// da Casa inteira pro caderno de logs (ver lib/logs.js). O que já ia
// pros Logs do Render continua indo igual.
require('./lib/logs').instalarConsole();

const app = express();
app.set('trust proxy', 1); // o Render fica na frente do app
app.disable('x-powered-by');

// Cabeçalhos de segurança do painel
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // img-src/media-src com https: => fotos, áudios e vídeos de outros sites aparecem no chat.
  // connect-src com https: => deixa o chat BAIXAR/COPIAR a mídia de verdade (sem isso ele só abre em outra aba).
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; style-src 'self'; script-src 'self'; connect-src 'self' https:; frame-src https://www.youtube-nocookie.com https://www.youtube.com; frame-ancestors 'none'");
  next();
});

// CORS: só para /v1 (o painel usa o mesmo domínio e não precisa disso)
function cors(req, res, next) {
  const origin = req.headers.origin;
  const any = cfg.CORS_ORIGINS.includes('*');
  if (origin && (any || cfg.CORS_ORIGINS.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', any ? '*' : origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-master-key');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
}

// Para o UptimeRobot manter o serviço acordado (GET e HEAD)
app.get('/health', (req, res) => res.json({ status: 'ok' }));

// Diagnóstico aberto (dá para ver no navegador do celular, sem chave): só mostra
// hora, rota, status e uma dica da chave usada. Nunca a chave, o corpo ou o IP.
app.get('/diag', (req, res) => res.json({ ok: true, ...diag.resumo(15) }));

// Compatibilidade: painéis de bot às vezes montam o caminho sem /v1, com /v1 repetido
// ou com /openai na frente. Todos viram /v1/chat/completions ou /v1/models.
app.use((req, res, next) => {
  const m = req.path.match(/^\/(?:openai\/)?(?:v1\/)*(chat\/completions|models|chat)\/?$/);
  if (m && req.path !== '/v1/' + m[1]) {
    const q = req.url.indexOf('?');
    req.url = '/v1/' + m[1] + (q >= 0 ? req.url.slice(q) : '');
  }
  next();
});

app.use('/webhook/whatsapp', express.json({ limit: cfg.BODY_LIMIT }), require('./routes/whatsapp'));
app.get('/midia/:id', (req, res) => { const m = require('./lib/midias').pegar(req.params.id); if (!m) return res.status(404).send('expirou'); res.setHeader('Content-Type', m.mime); return res.send(m.buffer); });
// NOVO (20/12/2026): arquivo de vídeo baixado de verdade, servido em pedaços do disco
// (sendFile usa stream; nada de arquivo inteiro na memória). Expira em 2 horas.
app.get('/midia-arquivo/:id', (req, res) => { const a = require('./lib/baixar').pegarArquivo(req.params.id); if (!a) return res.status(404).send('expirou'); res.setHeader('Content-Type', a.mime); res.setHeader('Content-Length', a.tamanho); return res.sendFile(a.caminho); });
app.use('/download', rateLimit(), require('./routes/download'));
app.use('/v1', diag.middleware, cors, rateLimit(), requireApi, express.json({ limit: cfg.CHAT_BODY_LIMIT }), require('./routes/v1'));
// NOVO (29/12/2026, aprovado pelo dono): Diamante Black Fase 1 —
// memoria viva do Onix ligada na Casa, so acrescentando. Porta
// protegida no jeito da Casa: rateLimit + requireMaster (x-master-key)
// + JSON com limite pequeno. Liga/desliga por DIAMANTE_BLACK_LIGADO
// (padrao ligado; =nao desliga so esta porta). Ver lib/diamante-black-casa.js.
app.use('/admin/diamante-black', rateLimit(), requireMaster, express.json({ limit: '16mb' }), require('./lib/diamante-black-casa').criarRouter()); // Fase 3: PDF/TXT base64
// NOVO (30/12/2026, passo 3 do Onix): porta cliente do Diamante
// Black com chave-filha propria (DIAMANTE_BLACK_KEY), so conversar.
app.use('/cliente/diamante-black', rateLimit(), express.json({ limit: '16mb' }), require('./lib/diamante-black-casa').criarRouterCliente());
app.use('/admin', rateLimit(), requireMaster, express.json({ limit: cfg.ADMIN_BODY_LIMIT }), require('./routes/admin'));

// NOVO (20/12/2026): página de documentação (melhoria 7) — casa/porta/
// chave e cada porta com exemplo pronto, sem nenhuma chave real.
app.get('/docs', (req, res) => res.type('html').send(require('./lib/docs').paginaDocs(req.get('host'))));

// Ícones do PWA: PNG de verdade servido da lib (ver lib/icones-pwa.js)
app.get('/icons/:nome', require('./lib/icones-pwa').servirIcone);

app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));

app.use((req, res) => {
  res.status(404).json({ ok: false, erro: 'Rota não encontrada.', codigo: 'nao_encontrado' });
});

// Todos os erros saem em JSON claro, em português
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof ApiError) {
    return res.status(err.status).json({ ok: false, erro: err.message, codigo: err.codigo, ...(err.detalhes ? { detalhes: err.detalhes } : {}) });
  }
  if (err && err.type === 'entity.too.large') return res.status(413).json({ ok: false, erro: 'Corpo do pedido grande demais.', codigo: 'corpo_grande' });
  if (err && (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400))) return res.status(400).json({ ok: false, erro: 'JSON inválido no corpo do pedido.', codigo: 'json_invalido' });
  console.error('[erro]', err && err.message);
  res.status(500).json({ ok: false, erro: 'Erro interno do servidor.', codigo: 'erro_interno' });
});

process.on('unhandledRejection', (e) => console.error('[promessa rejeitada]', e && e.message));

store.init().then(() => {
  const s = store.stats();
  app.listen(cfg.PORT, () => {
    console.log(`Chave Mestra no ar na porta ${cfg.PORT} | itens: ${s.total} | persistência: ${s.modo}`);
    s.avisos.forEach((a) => console.warn('AVISO:', a));
    // NOVO (20/12/2026, melhoria 5): robô que testa os itens de tempos em
    // tempos, com trava — download-youtube e protegidos nunca são
    // desativados. Ver lib/robo.js. ROBO_DESLIGAR=1 desliga o periódico.
    require('./lib/robo').iniciar();
  });
}).catch((e) => {
  console.error('Falha ao iniciar:', e && e.message);
  process.exit(1);
});

module.exports = app;

// ALIVIO DE MEMORIA (NOVO 29/12/2026, aprovado pelo dono): vigia de
// memoria ligada desde o boot, medindo a cada 15s e guardando o pico
// com hora pro painel de logs (ver lib/memoria.js).
require('./lib/memoria').iniciarVigiaMemoria();
