// オフラインでも開けるように、初回のインストールで画面に必要な一式を保存する。
// - index.html：ネットワークを優先する。ただし電波が弱くて返事が来ないときは、少し待って保存した版を出す
// - 版番号つきの CSS・JS とアイコン：同じ URL の中身は変わらないので、保存した版をすぐ返す
//   （更新は index.html と sw.js の版番号を進めて配る）
// - Google Fonts：保存した版をすぐ返す。まだ無いときも長くは待たない（文字の読み込みで画面が止まらないように）
const scope = self.registration.scope;
const prefix = `kotaelog:${scope}:`;
const cacheName = prefix + "32";
// 文字の保存先は版をまたいで使い回す（版を上げても消さない）
const fontCache = "kotaelog-fonts";
const shell = [
  "index.html", "css/style.css?v=30", "js/data.js?v=5", "js/sync.js?v=1", "js/app.js?v=32",
  "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
].map(path => new URL(path, scope).href);
const index = shell[0];
const PAGE_WAIT = 2500; // index.html の返事をこれ以上待たない（ミリ秒）
const FONT_WAIT = 3000;
const FONT_ORIGINS = ["https://fonts.googleapis.com", "https://fonts.gstatic.com"];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell.map(url => new Request(url, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // 以前の版の Service Worker が使っていたキャッシュ（kotaelog-v2）も消す
    const old = key => (key.startsWith(prefix) && key !== cacheName) || key === "kotaelog-v2";
    await Promise.all(keys.filter(old).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

const wait = ms => new Promise(resolve => setTimeout(resolve, ms, "timeout"));

// ネットワークを優先し、失敗・5xx・待ちすぎのときは保存した版を返す
async function pageResponse(request) {
  const network = fetch(request, { cache: "no-cache" });
  network.catch(() => {});
  const saved = () => caches.match(index, { cacheName });
  try {
    const response = await Promise.race([network, wait(PAGE_WAIT)]);
    if (response === "timeout") return (await saved()) || await network;
    // 更新途中で通信が切れても、オフライン用の HTML と JS は同じ版で揃える。
    if (response.status >= 500) return (await saved()) || response;
    return response;
  } catch {
    return (await saved()) || Response.error();
  }
}

async function shellResponse(request, key) {
  const saved = await caches.match(key, { cacheName });
  if (saved) return saved;
  try {
    return await fetch(request);
  } catch {
    return Response.error();
  }
}

// Google Fonts：保存した版をすぐ返し、CSS だけは裏で新しくしておく。
// 初めてで返事が来ないときは、空の CSS を返して代わりのフォントで表示する。
async function fontResponse(event) {
  const { request } = event;
  const cache = await caches.open(fontCache);
  const saved = await cache.match(request);
  const isCss = new URL(request.url).origin === FONT_ORIGINS[0];
  const fromNetwork = () => fetch(request).then(response => {
    if (response.ok) return cache.put(request, response.clone()).then(() => response, () => response);
    return response;
  });
  if (saved) {
    if (isCss) event.waitUntil(fromNetwork().catch(() => {}));
    return saved;
  }
  const giveUp = () => (isCss ? new Response("", { headers: { "Content-Type": "text/css" } }) : Response.error());
  const network = fromNetwork();
  network.catch(() => {});
  try {
    const response = await Promise.race([network, wait(FONT_WAIT)]);
    return response === "timeout" ? giveUp() : response;
  } catch {
    return giveUp();
  }
}

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (FONT_ORIGINS.includes(url.origin)) {
    event.respondWith(fontResponse(event));
    return;
  }
  const path = url.origin + url.pathname;
  const key = request.mode === "navigate" && (path === scope || path === index) ? index : url.href;
  if (!shell.includes(key)) return;
  event.respondWith(key === index ? pageResponse(request) : shellResponse(request, key));
});
