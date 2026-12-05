/* Mes tournées : fonctionnement hors ligne.
   - L'appli (index.html, icônes, Leaflet, police) est gardée en mémoire : elle s'ouvre sans réseau.
   - Avec réseau, on prend toujours la dernière version publiée (mais on n'attend pas plus de 4 s).
   - Les morceaux de carte déjà affichés sont gardés (environ 60 Mo au plus) pour les revoir sans réseau.
   - Les services en ligne (équipe, rues, itinéraires) ne passent pas par ici. */
const APP = 'app-v1', LIBS = 'libs-v1', TILES = 'tuiles-v1';
const MAX_TILES = 4000, TILE_DAYS = 30;
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
const LIB_URLS = [
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js',
  'https://cdn.jsdelivr.net/npm/leaflet-polylineoffset@1.1.1/leaflet.polylineoffset.js',
  'https://fonts.googleapis.com/css2?family=Nunito:wght@500;600;700;800;900&display=swap'
];
const LIB_HOSTS = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

// Demande en mode CORS : la réponse est lisible et ne gonfle pas la place utilisée.
const corsFetch = url => fetch(new Request(url, {mode: 'cors', credentials: 'omit'}));

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const app = await caches.open(APP);
    await Promise.all(SHELL.map(u => app.add(new Request(u, {cache: 'reload'})).catch(() => {})));
    const libs = await caches.open(LIBS);
    await Promise.all(LIB_URLS.map(async u => { try { const r = await corsFetch(u); if (r.ok) await libs.put(u, r) } catch (e) {} }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (![APP, LIBS, TILES].includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) { e.respondWith(appFirst(req)); return }
  if (url.hostname === 'tile.openstreetmap.org') { e.respondWith(tile(req)); return }
  if (LIB_HOSTS.includes(url.hostname)) { e.respondWith(lib(req)); return }
  // le reste (Supabase, Valhalla, OSRM, Nominatim, Overpass) : réseau normal
});

// Appli : réseau d'abord (dernière version), mémoire si pas de réseau ou trop lent.
async function appFirst(req) {
  const cache = await caches.open(APP), nav = req.mode === 'navigate';
  const net = fetch(req).then(r => { if (r.ok && !r.redirected) cache.put(nav ? 'index.html' : req, r.clone()).catch(() => {}); return r });
  net.catch(() => {});
  const slow = new Promise(res => setTimeout(res, 4000));
  try {
    const r = await Promise.race([net, slow.then(() => null)]);
    if (r) return r;
  } catch (err) {}
  const hit = nav ? (await cache.match('index.html')) || (await cache.match('./')) : await cache.match(req, {ignoreSearch: true});
  if (hit) return hit;
  return net; // rien en mémoire : on attend quand même le réseau
}

// Bibliothèques et police : elles ne changent jamais (adresse avec version), mémoire d'abord.
async function lib(req) {
  const cache = await caches.open(LIBS), hit = await cache.match(req.url);
  if (hit) return hit;
  try { const r = await corsFetch(req.url); if (r.ok) cache.put(req.url, r.clone()); return r }
  catch (e) { return fetch(req) }
}

// Carte : morceau gardé en mémoire s'il a moins de 30 jours, sinon on le redemande.
let puts = 0;
async function tile(req) {
  const cache = await caches.open(TILES), hit = await cache.match(req.url);
  const fresh = hit && Date.now() - (+hit.headers.get('x-saved') || 0) < TILE_DAYS * 864e5;
  if (fresh) return hit;
  try {
    const r = await corsFetch(req.url);
    if (!r.ok) return hit || (await parentTile(cache, req.url)) || r;
    const blob = await r.blob();
    const saved = new Response(blob, {headers: {'Content-Type': r.headers.get('Content-Type') || 'image/png', 'x-saved': String(Date.now())}});
    await cache.put(req.url, saved.clone());
    if (++puts % 50 === 0) trimTiles(cache);
    return saved;
  } catch (e) {
    return hit || (await parentTile(cache, req.url)) || Response.error();
  }
}
// Hors ligne, morceau jamais vu à ce zoom : on agrandit le bon coin d'un morceau gardé à un zoom plus faible.
async function parentTile(cache, url) {
  const m = url.match(/\/(\d+)\/(\d+)\/(\d+)\.png/); if (!m || typeof OffscreenCanvas === 'undefined') return null;
  const [z, x, y] = m.slice(1).map(Number);
  for (let d = 1; d <= 7 && z - d >= 0; d++) {
    const px = x >> d, py = y >> d, hit = await cache.match(`https://tile.openstreetmap.org/${z - d}/${px}/${py}.png`);
    if (!hit) continue;
    try {
      const bmp = await createImageBitmap(await hit.blob()), n = 1 << d, s = 256 / n;
      const c = new OffscreenCanvas(256, 256), g = c.getContext('2d');
      g.drawImage(bmp, (x - px * n) * s, (y - py * n) * s, s, s, 0, 0, 256, 256);
      return new Response(await c.convertToBlob({type: 'image/png'}), {headers: {'Content-Type': 'image/png'}});
    } catch (e) { return null }
  }
  return null;
}
async function trimTiles(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]); // les plus anciens d'abord
}
