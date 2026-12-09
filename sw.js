// AudioSense phone version — offline support. Keeps every app file on the phone so it opens without internet.
// tools/make-phone.ps1 fills in VERSION and the file list when it builds the package.
const VERSION = 'audiosense-0.8.0-202612090259';
const FILES = ['./', 'index.html', 'localdb.js', 'manifest.webmanifest', 'phone.css', 'phone.js', 'css/app.css', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'js/core/calibration.js', 'js/core/capture-worklet.js', 'js/core/engine.js', 'js/core/store.js', 'js/core/theme-boot.js', 'js/core/ui.js', 'js/dsp/acoustics.js', 'js/dsp/analyzer.js', 'js/dsp/assistant.js', 'js/dsp/commentator.js', 'js/dsp/compare.js', 'js/dsp/features.js', 'js/dsp/feedback.js', 'js/dsp/fft.js', 'js/dsp/loudness.js', 'js/dsp/mixers.js', 'js/dsp/profiles.js', 'js/dsp/room.js', 'js/dsp/spl.js', 'js/dsp/stageplot.js', 'js/dsp/venue.js', 'js/modules/components.js', 'js/modules/equipment.js', 'js/modules/printplan.js', 'js/modules/venue.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(FILES.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('audiosense-') && k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Newest files from the internet when online (so all files always match), the saved copy when offline.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || (e.request.mode === 'navigate' ? caches.match('./index.html') : Response.error()))));
});
