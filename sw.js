/* Service worker do Meu Caixa: deixa o app abrir sem internet.
   Estratégia: rede primeiro, com o guardado como reserva (sem internet o app continua abrindo).
   Ao publicar uma versão nova, troque o número em VERSAO para limpar o guardado antigo. */
const VERSAO = 'v20';
const CACHE = 'meu-caixa-' + VERSAO;
const ARQUIVOS = [
  './', 'index.html', 'inicio.js', 'styles.css', 'logic.js', 'db.js', 'fatura.js', 'nuvem.js', 'juntos.js', 'sync.js', 'app.js', 'manifest.webmanifest', 'bricolage.woff2', 'instrument.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Rede primeiro (com 4 s de paciência): assim o app sempre abre na versão mais nova, sem misturar arquivos velhos e novos.
// Sem internet (ou rede muito lenta), usa o que está guardado.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  if (new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    try {
      const r = await Promise.race([
        fetch(e.request),
        new Promise((_, rej) => setTimeout(() => rej(new Error('lento')), 4000)),
      ]);
      if (r.ok) { const copia = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copia)); }
      return r;
    } catch (err) {
      const guardado = await caches.match(e.request);
      if (guardado) return guardado;
      return fetch(e.request); // nada guardado: espera a rede mesmo
    }
  })());
});
