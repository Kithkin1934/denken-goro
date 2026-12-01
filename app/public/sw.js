// オフラインでも開けるように、アプリ本体（HTML・JS・CSS・アイコン）を保存しておく。
// 問題の画像や学習記録は IndexedDB にあるので、ここでは扱わない。
// 名前を変えると保存済みの JS まで消えてオフラインで開けなくなるので、v1 のまま使う
const CACHE = 'denken-goro-v1';
const INDEX = './index.html';

/** 指定の時間で諦める（ネットがつながらないまま待ち続けないように） */
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

/** ページ本体を取ってきて保存する。保存した中身（転送を経ていない作り直した応答）を返す */
async function fetchIndex() {
  const res = await fetch(INDEX, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const page = () => new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  const cache = await caches.open(CACHE);
  // ページが使う JS・CSS も先に保存しておく（次にオフラインで開いても動くように）
  const assets = [...html.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+)"/g)].map((m) => `./${m[1]}`);
  await Promise.all(assets.map(async (a) => { if (!(await cache.match(a))) await cache.add(a).catch(() => {}); }));
  await cache.put(INDEX, page());
  return page();
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    await fetchIndex().catch(() => {});
    const cache = await caches.open(CACHE);
    await cache.addAll(['./manifest.webmanifest', './apple-touch-icon.png']).catch(() => {});
  })());
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (req.mode === 'navigate') {
    // ページ本体: 保存してあるものをすぐに出し、裏でネットから最新を取って保存する（次に開いたときに新しくなる）。
    // ネットの応答を待ってから出すと、電波が弱いときに「読み込み中」のまま止まってしまうため。
    const update = fetchIndex();
    e.waitUntil(update.catch(() => {}));
    e.respondWith((async () => {
      const hit = await caches.match(INDEX);
      if (hit) return hit;
      try { return await withTimeout(update, 15000); } catch { return (await caches.match(INDEX)) ?? Response.error(); }
    })());
    return;
  }
  // JS・CSS・画像: 保存してあればそれを使い、なければ取りに行って保存する（ファイル名に版が入っているので古くならない）
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })),
  );
});
