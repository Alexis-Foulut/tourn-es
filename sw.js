/* Mes tournées : fonctionnement hors ligne.
   - L'appli (index.html, icônes, moteur de carte MapLibre, police) est gardée en mémoire : elle s'ouvre sans réseau.
   - Avec réseau, on prend toujours la dernière version publiée (mais on n'attend pas plus de 4 s).
   - Les morceaux de carte (OpenFreeMap) déjà affichés sont gardés pour les revoir sans réseau.
     Un morceau du zoom 14 couvre environ 2 km : au-delà, la carte zoome dans ce morceau, donc pas de flou.
   - Les services en ligne (équipe, rues, itinéraires) ne passent pas par ici. */
const APP = 'app-v9', LIBS = 'libs-v2', TILES = 'tuiles-v2';
const MAX_TILES = 3000, TILE_DAYS = 30;
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'images/camion.webp', 'images/vide.webp', 'images/poubelle-om.webp', 'images/poubelle-cs.webp', 'images/collectif.webp', 'images/vidage.webp', 'images/equipe.webp', 'images/poubelle-verre.webp', 'images/poubelle-bio.webp', 'images/colonne-verre.webp', 'images/balayeuse.webp', 'images/corbeille.webp', 'images/laveuse.webp', 'images/benne.webp', 'images/camion-grue.webp', 'images/encombrants.webp', 'images/dechets-verts.webp', 'images/dechetterie.webp', 'images/deneigeuse.webp', 'images/saleuse.webp', 'images/lame-neige.webp', 'images/depot-sel.webp', 'images/camionnette.webp', 'images/journaux.webp', 'images/repas.webp', 'images/depot.webp', 'images/bus.webp', 'images/voiture-ronde.webp', 'images/utilitaire.webp'];
const LIB_URLS = [
  'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css',
  'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js',
  'https://fonts.googleapis.com/css2?family=Nunito:wght@500;600;700;800;900&display=swap'
];
const LIB_HOSTS = ['unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const MAP_HOST = 'tiles.openfreemap.org';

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
  if (url.hostname === MAP_HOST) {
    // description de la carte (change chaque semaine) : réseau d'abord ; polices : jamais changées ; morceaux : mémoire d'abord
    if (url.pathname.endsWith('.pbf') && !url.pathname.startsWith('/fonts/')) e.respondWith(tile(req));
    else if (url.pathname.startsWith('/fonts/')) e.respondWith(lib(req));
    else e.respondWith(netFirst(req));
    return;
  }
  if (LIB_HOSTS.includes(url.hostname)) { e.respondWith(lib(req)); return }
  // le reste (Supabase, Valhalla, OSRM, Nominatim, Overpass) : réseau normal
});

const timeout = ms => new Promise(res => setTimeout(() => res(null), ms));

// Appli : réseau d'abord (dernière version), mémoire si pas de réseau ou trop lent.
async function appFirst(req) {
  const cache = await caches.open(APP), nav = req.mode === 'navigate';
  const net = fetch(req).then(r => { if (r.ok && !r.redirected) cache.put(nav ? 'index.html' : req, r.clone()).catch(() => {}); return r });
  net.catch(() => {});
  try { const r = await Promise.race([net, timeout(4000)]); if (r) return r } catch (err) {}
  const hit = nav ? (await cache.match('index.html')) || (await cache.match('./')) : await cache.match(req, {ignoreSearch: true});
  if (hit) return hit;
  return net; // rien en mémoire : on attend quand même le réseau
}

// Description de la carte : réseau d'abord, mémoire si pas de réseau.
async function netFirst(req) {
  const cache = await caches.open(LIBS);
  try {
    const r = await Promise.race([corsFetch(req.url), timeout(4000)]);
    if (r && r.ok) { cache.put(req.url, r.clone()); return r }
  } catch (e) {}
  return (await cache.match(req.url)) || corsFetch(req.url);
}

// Bibliothèques et polices : elles ne changent jamais (adresse avec version), mémoire d'abord.
async function lib(req) {
  const cache = await caches.open(LIBS), hit = await cache.match(req.url);
  if (hit) return hit;
  try { const r = await corsFetch(req.url); if (r.ok) cache.put(req.url, r.clone()); return r }
  catch (e) { return fetch(req) }
}

// Morceaux de carte : gardés en mémoire s'ils ont moins de 30 jours, sinon on les redemande.
let puts = 0;
async function tile(req) {
  const cache = await caches.open(TILES), hit = await cache.match(req.url);
  const fresh = hit && Date.now() - (+hit.headers.get('x-saved') || 0) < TILE_DAYS * 864e5;
  if (fresh) return hit;
  try {
    const r = await corsFetch(req.url);
    if (!r.ok) return hit || r;
    const blob = await r.blob();
    const saved = new Response(blob, {headers: {'Content-Type': r.headers.get('Content-Type') || 'application/x-protobuf', 'x-saved': String(Date.now())}});
    await cache.put(req.url, saved.clone());
    if (++puts % 50 === 0) trimTiles(cache);
    return saved;
  } catch (e) {
    return hit || new Response(null, {status: 204}); // pas de réseau : morceau vide (la carte garde ce qu'elle a)
  }
}
async function trimTiles(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]); // les plus anciens d'abord
}
