// ページ本体(index.html / app.js / style.css)を手元に保存しておき、電波がないときだけそれを使う。
// 電波があるときは毎回ネットの最新版を取りに行く(更新がすぐ届くように)。
// 音声(data/)は app.js が自分で保存・読み出しするので、ここでは触らない。
//
// 止めたいとき(不具合が出たときの非常手段): このファイルの中身を
//   self.addEventListener("install", () => self.skipWaiting());
//   self.addEventListener("activate", (e) => e.waitUntil(caches.keys()
//     .then((ks) => Promise.all(ks.map((k) => caches.delete(k))))
//     .then(() => self.registration.unregister())));
// だけにして公開すると、次に電波のあるところで開いたスマホから順に元の状態に戻る。
"use strict";
var SHELL = "yomiage-shell";
var FILES = ["./", "index.html", "app.js", "style.css"];
var WAIT_MS = 3000;   // これ以上ネットの返事がなく、保存分があるときは保存分を使う

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(SHELL).then(function (c) {
    return c.addAll(FILES.map(function (u) { return new Request(u, { cache: "no-cache" }); }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (e) {
  e.waitUntil(self.clients.claim());
});

function isShell(url) {
  if (url.origin !== self.location.origin) return false;
  var base = self.registration.scope;
  if (url.href.indexOf(base) !== 0) return false;
  var rest = url.pathname.slice(new URL(base).pathname.length);
  return rest === "" || rest === "index.html" || rest === "app.js" || rest === "style.css";
}

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (!isShell(url)) return;
  var key = url.pathname.slice(new URL(self.registration.scope).pathname.length) || "./";
  e.respondWith(caches.open(SHELL).then(function (c) {
    return c.match(key).then(function (hit) {
      var net = fetch(url.href, { cache: "no-cache" }).then(function (r) {
        if (r.ok) c.put(key, r.clone());
        return r;
      });
      if (!hit) return net;
      return new Promise(function (resolve) {
        var done = false;
        var t = setTimeout(function () { if (!done) { done = true; resolve(hit); } }, WAIT_MS);
        net.then(function (r) {
          if (done) return;
          done = true; clearTimeout(t);
          resolve(r.ok ? r : hit);
        }, function () {
          if (done) return;
          done = true; clearTimeout(t); resolve(hit);
        });
      });
    });
  }));
});
