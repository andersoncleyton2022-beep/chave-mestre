// Chave Mestra — PWA: cacheia SÓ o casco (tela do painel).
// Resposta de API/painel com chave NUNCA entra no cache: vai sempre pra rede.
const CACHE = 'chave-mestra-casco-v26'; // NOVO 31/12: Alimentar identifica arquivo e preenche titulo/etiquetas // NOVO 30/12: excluir documento no Alimentar // NOVO (25/12/2026): aba Projetos no casco
const CASCO = [
  '/',
  '/index.html',
  '/style.css?v=22',
  '/app.js?v=45',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-192.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png'
];
const CASCO_PATHS = new Set(['/', '/index.html', '/style.css', '/app.js', '/manifest.json', '/sw.js']);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(CASCO)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return; // POST etc.: rede direto, sem cache
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // outro site: rede direto
  const ehCasco = CASCO_PATHS.has(url.pathname) || url.pathname.startsWith('/icons/');
  if (!ehCasco) return; // API/painel com chave: rede direto, NUNCA cachear
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((guardado) => {
      const rede = fetch(req).then((resp) => {
        if (resp && resp.ok) {
          const copia = resp.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copia));
        }
        return resp;
      }).catch(() => guardado);
      return guardado || rede;
    })
  );
});
