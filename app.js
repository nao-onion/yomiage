// 読み上げ音声の再生ページ。
// 最初に暗号化された音声を全部ダウンロードしてメモリに持ち、以後は通信しない。
// ダウンロードしたものはスマホにも保存し、電波がないときの再読み込みではそれを使う(sw.js も参照)。
// 番号(3 桁)を入れると、その番号から鍵を作って手元で復号し、長押しで 1 回だけ再生する。
"use strict";
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var LOCK = "veasy-lock";            // 間違えたときの待ち時間(再読み込みしても続く)
  var manifest = null;
  var store = {};                     // ファイル名 → 暗号化された中身(ArrayBuffer)
  var player = $("player");
  var code = "";
  var busy = false;
  var playUrl = null;

  function b64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function show(id) {
    ["s-loading", "s-ready", "s-pad", "s-confirm", "s-play"].forEach(function (s) { $(s).hidden = s !== id; });
  }

  // ---- 読み込み ----
  // 電波があるときは毎回ネットから取り、取れたものはスマホに保存しておく(DATA)。
  // ネットが失敗した・WAIT_MS 待っても返事がないときだけ、保存分を使う。
  var DATA = "yomiage-data";
  var WAIT_MS = 3000;
  var hasCache = !!window.caches;
  function cacheGet(url) {
    if (!hasCache) return Promise.resolve(null);
    return caches.open(DATA).then(function (c) { return c.match(url); }).catch(function () { return null; });
  }
  function cachePut(url, buf) {
    if (!hasCache) return;
    caches.open(DATA).then(function (c) { return c.put(url, new Response(buf)); }).catch(function () {});
  }
  // onProgress には「これまでに受け取ったバイト数」を渡す(保存分に切り替えたら数え直し)
  function fetchNet(url, onProgress, ctl, onHeaders) {
    return fetch(url, { cache: "no-cache", signal: ctl ? ctl.signal : undefined }).then(function (r) {
      onHeaders();
      if (!r.ok) throw new Error(r.status + " " + url);
      if (!r.body || !r.body.getReader) return r.arrayBuffer().then(function (b) { onProgress(b.byteLength); return b; });
      var reader = r.body.getReader(), parts = [], n = 0;
      function pump() {
        return reader.read().then(function (x) {
          if (x.done) {
            var out = new Uint8Array(n), o = 0;
            parts.forEach(function (p) { out.set(p, o); o += p.length; });
            return out.buffer;
          }
          parts.push(x.value); n += x.value.length; onProgress(n);
          return pump();
        });
      }
      return pump();
    });
  }
  function fetchBuf(url, onProgress) {
    onProgress = onProgress || function () {};
    return cacheGet(url).then(function (hit) {
      var ctl = window.AbortController ? new AbortController() : null;
      var timer = null, given = false;
      var net = fetchNet(url, function (n) { if (!given) onProgress(n); }, ctl, function () { clearTimeout(timer); })
        .then(function (buf) { cachePut(url, buf.slice(0)); return buf; });
      if (!hit) return net;
      var fromCache = function () {
        if (given) return null;
        given = true;
        if (ctl) ctl.abort();
        return hit.arrayBuffer().then(function (b) { onProgress(b.byteLength); return b; });
      };
      return new Promise(function (resolve, reject) {
        timer = setTimeout(function () { resolve(fromCache()); }, WAIT_MS);
        net.then(function (b) { clearTimeout(timer); if (!given) { given = true; resolve(b); } },
                 function () { clearTimeout(timer); var p = fromCache(); if (p) resolve(p); });
      });
    });
  }
  // 今の manifest に無い古い音声を保存分から消す(録音を差し替えたあとに溜まらないように)
  function prune(m) {
    if (!hasCache) return;
    var keep = { "data/manifest.json": 1 };
    m.files.forEach(function (f) { keep["data/" + f.name] = 1; });
    caches.open(DATA).then(function (c) {
      return c.keys().then(function (ks) {
        ks.forEach(function (r) {
          var path = new URL(r.url).pathname, i = path.lastIndexOf("/data/");
          if (i < 0 || !keep[path.slice(i + 1)]) c.delete(r);
        });
      });
    }).catch(function () {});
  }

  function load() {
    show("s-loading");
    $("retry").hidden = true;
    $("load-msg").textContent = "音声を読み込んでいます";
    var p = manifest ? Promise.resolve(manifest)
      : fetchBuf("data/manifest.json").then(function (b) { return JSON.parse(new TextDecoder().decode(b)); });
    p.then(function (m) {
      manifest = m;
      if (m.title) { $("title").textContent = m.title; document.title = m.title + "｜よみあげ"; }
      var todo = m.files.filter(function (f) { return !store[f.name]; });
      var total = m.files.reduce(function (a, f) { return a + f.size; }, 0);
      var done = m.files.reduce(function (a, f) { return a + (store[f.name] ? f.size : 0); }, 0);
      var partial = {};
      function progress() {
        var x = done; for (var k in partial) x += partial[k];
        var pct = Math.min(100, Math.floor(x / total * 100));
        $("load-bar").style.width = pct + "%";
        $("load-num").textContent = pct + "%（" + (x / 1048576).toFixed(1) + " / " + (total / 1048576).toFixed(1) + " MB）";
      }
      progress();
      return Promise.all(todo.map(function (f) {
        partial[f.name] = 0;
        return fetchBuf("data/" + f.name, function (n) { partial[f.name] = n; progress(); })
          .then(function (buf) { store[f.name] = buf; delete partial[f.name]; done += f.size; progress(); },
                function (e) { delete partial[f.name]; progress(); throw e; });
      }));
    }).then(function () {
      prune(manifest);
      show("s-ready");
    }).catch(function () {
      $("load-msg").textContent = "読み込みに失敗しました。電波のよいところで、もう一度お試しください";
      $("retry").hidden = false;
    });
  }

  // ---- はじめる(iPhone はタップした中で一度鳴らした audio でないと、あとから鳴らせない) ----
  function silentWav() {
    var n = 4410, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
    function s(o, t) { for (var i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); }
    s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 44100, true); v.setUint32(28, 88200, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 2, true);
    return URL.createObjectURL(new Blob([b], { type: "audio/wav" }));
  }
  $("start").addEventListener("click", function () {
    player.src = silentWav();
    var p = player.play(); if (p && p.catch) p.catch(function () {});
    toPad();
  });
  $("retry").addEventListener("click", load);

  // ---- 番号入力 ----
  function lockLeft() {
    try { var l = JSON.parse(localStorage.getItem(LOCK) || "{}"); return Math.max(0, (l.until || 0) - Date.now()); } catch (e) { return 0; }
  }
  function fails() { try { return JSON.parse(localStorage.getItem(LOCK) || "{}").fails || 0; } catch (e) { return 0; } }
  function setLock(f, ms) { try { localStorage.setItem(LOCK, JSON.stringify({ fails: f, until: Date.now() + ms })); } catch (e) {} }

  function message(t, bad) { var m = $("pad-msg"); m.textContent = t; m.className = "prompt" + (bad ? " bad" : ""); }
  function drawSlots() {
    var sp = $("slots").children;
    for (var i = 0; i < 3; i++) { sp[i].textContent = code[i] || ""; sp[i].className = i === code.length ? "cur" : ""; }
  }
  function toPad(msg) {
    code = ""; busy = false; drawSlots(); show("s-pad");
    var left = lockLeft();
    if (left > 0) waitLock(left); else message(msg || "GM が言った番号を入れてください");
  }
  function waitLock(ms) {
    busy = true; $("pad").classList.add("locked");
    var end = Date.now() + ms;
    (function tick() {
      var s = Math.ceil((end - Date.now()) / 1000);
      if (s > 0) { message("番号がちがいます。" + s + " 秒お待ちください", true); setTimeout(tick, 250); return; }
      busy = false; $("pad").classList.remove("locked");
      code = ""; drawSlots(); message("GM が言った番号を入れてください");
    })();
  }

  function key(k) {
    if (busy) return;
    if (k === "del") { code = code.slice(0, -1); drawSlots(); return; }
    if (code.length >= 3) return;
    code += k; drawSlots();
    if (code.length === 3) submit(code);
  }
  $("pad").addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (b) key(b.getAttribute("data-k"));
  });
  document.addEventListener("keydown", function (e) {
    if ($("s-pad").hidden) return;
    if (/^[0-9]$/.test(e.key)) key(e.key);
    else if (e.key === "Backspace") key("del");
  });

  // ---- 復号 ----
  function deriveKey(c) {
    return crypto.subtle.importKey("raw", new TextEncoder().encode(c), "PBKDF2", false, ["deriveKey"]).then(function (base) {
      return crypto.subtle.deriveKey({ name: "PBKDF2", salt: b64(manifest.salt), iterations: manifest.iter, hash: "SHA-256" },
        base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    });
  }
  function openBox(k) {
    // 鍵が合う箱はひとつだけ。合わない箱は復号に失敗する。
    var list = manifest.entries;
    function at(i) {
      if (i >= list.length) return Promise.resolve(null);
      return crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(list[i].iv) }, k, b64(list[i].box))
        .then(function (pt) { return JSON.parse(new TextDecoder().decode(pt)); }, function () { return at(i + 1); });
    }
    return at(0);
  }

  function submit(c) {
    busy = true;
    message("確認しています…");
    var k;
    deriveKey(c).then(function (key) { k = key; return openBox(k); }).then(function (meta) {
      if (!meta) {
        var f = fails() + 1, wait = f <= 3 ? 3000 : 10000;
        setLock(f, wait);
        $("slots").classList.add("shake");
        if (navigator.vibrate) navigator.vibrate(120);
        setTimeout(function () { $("slots").classList.remove("shake"); code = ""; drawSlots(); }, 380);
        waitLock(wait);
        return;
      }
      setLock(0, 0);
      return crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(meta.iv) }, k, store[meta.file]).then(function (audio) {
        prepare(meta.label, new Blob([audio], { type: meta.mime || "audio/mpeg" }));
      });
    }).catch(function () {
      toPad("再生できませんでした。もう一度番号を入れてください");
    });
  }

  // ---- 確認(長押しで再生) ----
  var HOLD_MS = 1000;
  var holdTimer = 0;
  function prepare(label, blob) {
    if (playUrl) URL.revokeObjectURL(playUrl);
    playUrl = URL.createObjectURL(blob);
    player.src = playUrl;              // 先に読ませておき、長押しが終わったらすぐ鳴らす
    $("c-label").textContent = label;
    $("now").textContent = label;
    holdOff();
    show("s-confirm");
  }
  function holdOn(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (holdTimer) return;
    $("hold").classList.add("on");
    $("hold-msg").textContent = "そのまま押しつづけて…";
    holdTimer = setTimeout(function () { holdTimer = 0; $("hold").classList.remove("on"); play(); }, HOLD_MS);
  }
  function holdOff() {
    clearTimeout(holdTimer); holdTimer = 0;
    $("hold").classList.remove("on");
    $("hold-msg").textContent = "長押しで再生";
  }
  var hb = $("hold");
  hb.addEventListener("pointerdown", holdOn);
  ["pointerup", "pointercancel", "pointerleave"].forEach(function (t) { hb.addEventListener(t, holdOff); });
  hb.addEventListener("contextmenu", function (e) { e.preventDefault(); });
  hb.addEventListener("keydown", function (e) { if ((e.key === " " || e.key === "Enter") && !e.repeat) holdOn(e); });
  hb.addEventListener("keyup", function (e) { if (e.key === " " || e.key === "Enter") holdOff(); });
  $("cancel").addEventListener("click", function () { endPlay(); });

  // ---- 再生(1 回だけ。終わったら番号入力に戻る) ----
  var raf = 0, startedAt = 0;
  function play() {
    $("play-bar").style.width = "0";
    $("tap-play").hidden = true;
    show("s-play");
    startedAt = Date.now();
    var p = player.play();
    if (p && p.catch) p.catch(function () { $("tap-play").hidden = false; });
    cancelAnimationFrame(raf);
    (function step() {
      if (player.duration > 0) $("play-bar").style.width = Math.min(100, player.currentTime / player.duration * 100) + "%";
      raf = requestAnimationFrame(step);
    })();
  }
  function endPlay(msg) {
    cancelAnimationFrame(raf);
    holdOff();
    player.pause();
    player.removeAttribute("src"); player.load();
    if (playUrl) { URL.revokeObjectURL(playUrl); playUrl = null; }
    toPad(msg);
  }
  $("tap-play").addEventListener("click", function () { $("tap-play").hidden = true; player.play().catch(function () { $("tap-play").hidden = false; }); });
  player.addEventListener("ended", function () { if (playUrl) endPlay("おわりました。次の番号を待ってください"); });
  $("stop").addEventListener("click", function () {
    if (Date.now() - startedAt < 1000) return;   // 長押しを離した拍子に押してしまわないように
    endPlay("とめました");
  });

  if (!window.crypto || !crypto.subtle) {
    $("load-msg").textContent = "このブラウザでは使えません。Safari か Chrome で開いてください";
    $("load-num").textContent = "";
    return;
  }
  // ---- 隠しリセット: 上の「よみあげ」を 2 秒以内に 7 回タップ ----
  // 保存した音声とページを消して、読み込み直す(番号を間違えたときの待ち時間は消さない)
  var taps = [];
  document.querySelector(".eyebrow").addEventListener("click", function () {
    var now = Date.now();
    taps = taps.filter(function (t) { return now - t < 2000; });
    taps.push(now);
    if (taps.length < 7) return;
    taps = [];
    if (!confirm("保存した音声を消して、最初から読み込み直しますか？（電波のあるところで行ってください）")) return;
    var jobs = [];
    if (hasCache) jobs.push(caches.keys().then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); }));
    if (navigator.serviceWorker) jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) {
      return Promise.all(rs.map(function (r) { return r.unregister(); }));
    }));
    Promise.all(jobs).catch(function () {}).then(function () { location.reload(); });
  });

  // ページ本体をスマホに保存しておく(電波がないときに再読み込みしても開けるように)
  if (navigator.serviceWorker && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js").catch(function () {});
  }
  load();
})();
