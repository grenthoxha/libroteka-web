const CACHE_NAME = 'libroteka-shell-v59';
const SHARED_CACHE_NAME = 'libroteka-shared-pdfs-v1';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/app.js',
  './js/app-version.js',
  './js/storage.js',
  './js/notes-sync.js',
  './js/pdf-text-utils.js',
  './js/runtime-config.js',
  './js/pdf-engine.js',
  './js/pdf-direct-editor.js',
  './js/github-db.js',
  './js/search-engine.js',
  './js/reader.js',
  './js/reader-extras.js',
  './js/stats.js',
  './js/qr-sync.js',
  './js/flashcards.js',
  './js/quote-card.js',
  './js/split-reader.js',
  './vendor/qrcode.min.js',
  './vendor/pdf-lib.min.js',
  './vendor/fontkit.umd.min.js',
  './vendor/fonts/DejaVuSans.ttf',
  './vendor/fonts/DejaVuSans-Bold.ttf',
  './vendor/fonts/DejaVuSerif.ttf',
  './vendor/fonts/DejaVuSansMono.ttf',
  './vendor/fonts/fontsource/arimo/latin-400-italic.ttf',
  './vendor/fonts/fontsource/arimo/latin-400-normal.ttf',
  './vendor/fonts/fontsource/arimo/latin-700-italic.ttf',
  './vendor/fonts/fontsource/arimo/latin-700-normal.ttf',
  './vendor/fonts/fontsource/crimson-pro/latin-400-italic.ttf',
  './vendor/fonts/fontsource/crimson-pro/latin-400-normal.ttf',
  './vendor/fonts/fontsource/crimson-pro/latin-700-italic.ttf',
  './vendor/fonts/fontsource/crimson-pro/latin-700-normal.ttf',
  './vendor/fonts/fontsource/inter/latin-400-italic.ttf',
  './vendor/fonts/fontsource/inter/latin-400-normal.ttf',
  './vendor/fonts/fontsource/inter/latin-700-italic.ttf',
  './vendor/fonts/fontsource/inter/latin-700-normal.ttf',
  './vendor/fonts/fontsource/league-spartan/latin-400-normal.ttf',
  './vendor/fonts/fontsource/league-spartan/latin-700-normal.ttf',
  './vendor/fonts/fontsource/montserrat/latin-400-italic.ttf',
  './vendor/fonts/fontsource/montserrat/latin-400-normal.ttf',
  './vendor/fonts/fontsource/montserrat/latin-700-italic.ttf',
  './vendor/fonts/fontsource/montserrat/latin-700-normal.ttf',
  './vendor/fonts/fontsource/noto-naskh-arabic/latin-400-normal.ttf',
  './vendor/fonts/fontsource/noto-naskh-arabic/latin-700-normal.ttf',
  './vendor/fonts/fontsource/noto-serif/latin-400-italic.ttf',
  './vendor/fonts/fontsource/noto-serif/latin-400-normal.ttf',
  './vendor/fonts/fontsource/noto-serif/latin-700-italic.ttf',
  './vendor/fonts/fontsource/noto-serif/latin-700-normal.ttf',
  './vendor/fonts/fontsource/patrick-hand/latin-400-normal.ttf',
  './vendor/fonts/fontsource/tinos/latin-400-italic.ttf',
  './vendor/fonts/fontsource/tinos/latin-400-normal.ttf',
  './vendor/fonts/fontsource/tinos/latin-700-italic.ttf',
  './vendor/fonts/fontsource/tinos/latin-700-normal.ttf',
  './vendor/pdfjs/pdf.min.mjs',
  './vendor/pdfjs/pdf.worker.min.mjs',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('libroteka-shell-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Android Web Share Target: receive PDF shared from WhatsApp, Telegram, Chrome, etc.
  if (event.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const files = formData.getAll('pdf').filter((f) => f && typeof f.arrayBuffer === 'function');
          if (files.length) {
            const cache = await caches.open(SHARED_CACHE_NAME);
            const manifest = [];
            for (let i = 0; i < files.length; i++) {
              const file = files[i];
              const key = `./__shared_pdf_${Date.now()}_${i}.pdf`;
              const buf = await file.arrayBuffer();
              await cache.put(
                key,
                new Response(buf, {
                  headers: {
                    'Content-Type': 'application/pdf',
                    'X-File-Name': encodeURIComponent(file.name || `liber-${i + 1}.pdf`),
                  },
                })
              );
              manifest.push({ key, name: file.name || `liber-${i + 1}.pdf` });
            }
            await cache.put(
              './__shared_manifest.json',
              new Response(JSON.stringify(manifest), {
                headers: { 'Content-Type': 'application/json' },
              })
            );
          }
        } catch (err) {
          console.error('Share target handling error:', err);
        }
        return Response.redirect('./index.html?shared=1', 303);
      })()
    );
    return;
  }

  // Never intercept GitHub API calls or non-GET requests
  if (event.request.method !== 'GET' || url.hostname === 'api.github.com') {
    return;
  }

  // Same-origin app shell: network-first with cache fallback for offline Android reading
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          return await cache.match(event.request) ||
            await cache.match(event.request, { ignoreSearch: true }) || Response.error();
        })
    );
  }
});
