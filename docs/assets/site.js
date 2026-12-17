(function(){
  window.__pulseReady = true;
  var REPO = "TheGreatAzizi/Pulse-Download-Manager";
  var L = {
    en: { latest: "Latest release", copied: "Address copied", fail: "Copy failed, select the address manually", platforms: "Windows · macOS · Linux · Android · Browser extension", top: "Back to top", lbClose: "Close", lbPrev: "Previous", lbNext: "Next" },
    fa: { latest: "آخرین انتشار", copied: "آدرس کپی شد", fail: "کپی نشد، آدرس را دستی انتخاب کنید", platforms: "Windows · macOS · Linux · Android · افزونه مرورگر", top: "بازگشت به بالا", lbClose: "بستن", lbPrev: "قبلی", lbNext: "بعدی" },
    ja: { latest: "最新リリース", copied: "アドレスをコピーしました", fail: "コピーできません、手動で選択してください", platforms: "Windows · macOS · Linux · Android · ブラウザ拡張機能", top: "トップへ戻る", lbClose: "閉じる", lbPrev: "前へ", lbNext: "次へ" },
    ru: { latest: "Последний релиз", copied: "Адрес скопирован", fail: "Не удалось скопировать, выберите адрес вручную", platforms: "Windows · macOS · Linux · Android · расширение браузера", top: "Наверх", lbClose: "Закрыть", lbPrev: "Назад", lbNext: "Вперёд" }
  };
  var lang = (document.documentElement.lang || "en").split("-")[0];
  var t = L[lang] || L.en;
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var finePointer = window.matchMedia("(pointer: fine)").matches;
  var smallScreen = window.matchMedia("(max-width: 767px)").matches;
  var lowPower = smallScreen || (navigator.connection && navigator.connection.saveData) || ((navigator.hardwareConcurrency || 8) <= 4);

  /* Latest release assets */
  var patterns = {
    setup: /Setup-(?!.*-(?:x64|arm64)\.exe$).*\.exe$/i,
    "setup-x64": /Setup.*-x64\.exe$/i,
    "setup-arm64": /Setup.*-arm64\.exe$/i,
    portable: /Portable-(?!.*-(?:x64|arm64)\.exe$).*\.exe$/i,
    "portable-x64": /Portable.*-x64\.exe$/i,
    "portable-arm64": /Portable.*-arm64\.exe$/i,
    macos: /macos.*\.dmg$/i,
    "macos-zip": /macos.*\.zip$/i,
    linux: /\.AppImage$/i,
    "linux-zsync": /\.AppImage\.zsync$/i,
    "linux-deb": /\.deb$/i,
    android: /android\.apk$/i,
    chrome: /Chrome-Extension.*\.zip$/i,
    firefox: /Firefox-Extension.*\.zip$/i
  };
  if (document.querySelector("[data-asset]")) fetch("https://api.github.com/repos/" + REPO + "/releases/latest", { headers: { "Accept": "application/vnd.github+json" } })
    .then(function(r){ return r.ok ? r.json() : null; })
    .then(function(rel){
      if (!rel) return;
      (rel.assets || []).forEach(function(asset){
        Object.keys(patterns).forEach(function(key){
          if (patterns[key].test(asset.name)) {
            document.querySelectorAll('[data-asset="' + key + '"]').forEach(function(el){
              el.href = asset.browser_download_url;
              if (el.hasAttribute("data-asset-name")) el.textContent = asset.name;
            });
          }
        });
      });
      var note = document.getElementById("version-note");
      if (note && rel.tag_name) {
        note.textContent = t.latest + " " + rel.tag_name + " · " + t.platforms;
      }
    })
    .catch(function(){ /* keep fallback links to the releases page */ });

  /* Copy wallet addresses */
  var toast = document.getElementById("toast");
  var toastTimer = null;
  function showToast(msg){
    toast.textContent = msg;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ toast.classList.remove("show"); }, 2200);
  }
  document.querySelectorAll("[data-copy]").forEach(function(btn){
    btn.addEventListener("click", function(){
      var text = btn.getAttribute("data-copy");
      function done(){
        showToast(t.copied);
        var br = btn.getBoundingClientRect();
        if (typeof burst === "function") burst(br.left + br.width / 2, br.top + br.height / 2);
        btn.classList.add("copied");
        setTimeout(function(){ btn.classList.remove("copied"); }, 1800);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function(){ fallback(); });
      } else { fallback(); }
      function fallback(){
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); done(); } catch(e) { showToast(t.fail); }
        document.body.removeChild(ta);
      }
    });
  });

  /* Keep the current section when switching language */
  document.querySelectorAll("[data-lang-link]").forEach(function(a){
    a.addEventListener("click", function(){
      if (window.location.hash) {
        a.href = a.href.split("#")[0] + window.location.hash;
      }
    });
  });

  var yearEl = document.querySelector("[data-year]");
  if (yearEl) yearEl.textContent = new Date().getFullYear();

  /* Scroll progress bar and header shadow */
  var progress = document.querySelector(".scroll-progress");
  var header = document.querySelector("header");
  var ticking = false;
  function onScroll(){
    var max = document.documentElement.scrollHeight - window.innerHeight;
    var y = window.scrollY || 0;
    if (progress) progress.style.width = (max > 0 ? (y / max) * 100 : 0) + "%";
    if (header) header.classList.toggle("scrolled", y > 12);
    ticking = false;
  }
  window.addEventListener("scroll", function(){
    if (!ticking) { ticking = true; requestAnimationFrame(onScroll); }
  }, { passive: true });
  onScroll();

  /* Reveal on scroll with a small stagger inside each group */
  document.querySelectorAll(".grid, .gallery, .phones, .dl-grid, .stats").forEach(function(group){
    Array.prototype.forEach.call(group.children, function(el, i){
      el.style.transitionDelay = (i * 70) + "ms";
    });
  });
  var revealEls = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && !reduced) {
    var io = new IntersectionObserver(function(entries){
      entries.forEach(function(en){
        if (en.isIntersecting) {
          var el = en.target;
          el.classList.add("in");
          setTimeout(function(){ el.style.transitionDelay = ""; }, 1500);
          io.unobserve(el);
        }
      });
    }, { threshold: 0.08 });
    revealEls.forEach(function(el){ io.observe(el); });
  } else {
    revealEls.forEach(function(el){ el.classList.add("in"); el.style.transitionDelay = ""; });
  }

  /* Reveal fallback: catch elements after anchor jumps or fast scrolls */
  function revealCheck(){
    revealEls.forEach(function(el){
      if (!el.classList.contains("in")) {
        var r = el.getBoundingClientRect();
        if (r.top < window.innerHeight * 0.94 && r.bottom > 0) {
          el.classList.add("in");
          el.style.transitionDelay = "";
        }
      }
    });
  }
  if (!reduced) {
    var revealTimer = null;
    window.addEventListener("scroll", function(){
      if (revealTimer) return;
      revealTimer = setTimeout(function(){ revealTimer = null; revealCheck(); }, 120);
    }, { passive: true });
    revealCheck();
  }

  /* Animated counters */
  if (!reduced && "IntersectionObserver" in window) {
    var counterIO = new IntersectionObserver(function(entries){
      entries.forEach(function(en){
        if (!en.isIntersecting) return;
        var el = en.target;
        counterIO.unobserve(el);
        var m = el.textContent.trim().match(/^(\d+)(.*)$/);
        if (!m) return;
        var target = parseInt(m[1], 10), suf = m[2] || "", dur = 1400, start = performance.now();
        (function tick(now){
          var p = Math.min(1, (now - start) / dur);
          var e = 1 - Math.pow(1 - p, 3);
          el.textContent = Math.round(target * e) + suf;
          if (p < 1) requestAnimationFrame(tick);
        })(start);
      });
    }, { threshold: 0.5 });
    document.querySelectorAll(".stat b").forEach(function(el){ counterIO.observe(el); });
  }

  if (!reduced && finePointer) {
    /* Cursor glow following the mouse */
    var glowOn = false;
    window.addEventListener("pointermove", function(e){
      document.documentElement.style.setProperty("--cx", e.clientX + "px");
      document.documentElement.style.setProperty("--cy", e.clientY + "px");
      if (!glowOn) { document.body.classList.add("glow-on"); glowOn = true; }
    }, { passive: true });

    /* Spotlight highlight and gentle 3D tilt on cards */
    document.querySelectorAll(".card, .dl-card").forEach(function(card){
      card.addEventListener("pointermove", function(e){
        var r = card.getBoundingClientRect();
        var px = (e.clientX - r.left) / r.width;
        var py = (e.clientY - r.top) / r.height;
        card.style.setProperty("--mx", (px * 100) + "%");
        card.style.setProperty("--my", (py * 100) + "%");
        card.style.transform = "translateY(-5px) perspective(850px) rotateX(" + ((0.5 - py) * 7).toFixed(2) + "deg) rotateY(" + ((px - 0.5) * 9).toFixed(2) + "deg)";
      });
      card.addEventListener("pointerleave", function(){ card.style.transform = ""; });
    });

    /* Gentle 3D tilt on the hero screenshot */
    var frame = document.querySelector(".shot-frame");
    if (frame) {
      frame.addEventListener("pointermove", function(e){
        var r = frame.getBoundingClientRect();
        var px = (e.clientX - r.left) / r.width - 0.5;
        var py = (e.clientY - r.top) / r.height - 0.5;
        frame.classList.add("tilting");
        frame.style.setProperty("--ry", (px * 5).toFixed(2) + "deg");
        frame.style.setProperty("--rx", (-py * 4).toFixed(2) + "deg");
      });
      frame.addEventListener("pointerleave", function(){
        frame.classList.remove("tilting");
        frame.style.setProperty("--rx", "0deg");
        frame.style.setProperty("--ry", "0deg");
      });
    }
  }

  /* ---------- Extra effects ---------- */

  /* Floating particles with connecting lines (skipped on small or low-power devices) */
  if (!reduced && !lowPower) {
    var pc = document.createElement("canvas");
    pc.id = "particles";
    pc.setAttribute("aria-hidden", "true");
    document.body.appendChild(pc);
    var pctx = pc.getContext("2d");
    var pw = 0, ph = 0, parts = [], rafId = null;
    function pResize(){
      var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      pw = window.innerWidth; ph = window.innerHeight;
      pc.width = pw * dpr; pc.height = ph * dpr;
      pc.style.width = pw + "px"; pc.style.height = ph + "px";
      pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var count = Math.min(60, Math.floor(pw / 22));
      parts = [];
      for (var i = 0; i < count; i++) {
        parts.push({ x: Math.random() * pw, y: Math.random() * ph, vx: (Math.random() - 0.5) * 0.35, vy: (Math.random() - 0.5) * 0.35, r: Math.random() * 1.6 + 0.6 });
      }
    }
    function pDraw(){
      pctx.clearRect(0, 0, pw, ph);
      var i, j, a, b, dx, dy, d2;
      for (i = 0; i < parts.length; i++) {
        a = parts[i];
        a.x += a.vx; a.y += a.vy;
        if (a.x < 0 || a.x > pw) a.vx *= -1;
        if (a.y < 0 || a.y > ph) a.vy *= -1;
        for (j = i + 1; j < parts.length; j++) {
          b = parts[j]; dx = a.x - b.x; dy = a.y - b.y; d2 = dx * dx + dy * dy;
          if (d2 < 12100) {
            pctx.strokeStyle = "rgba(96,165,250," + (0.16 * (1 - d2 / 12100)).toFixed(3) + ")";
            pctx.lineWidth = 1;
            pctx.beginPath(); pctx.moveTo(a.x, a.y); pctx.lineTo(b.x, b.y); pctx.stroke();
          }
        }
      }
      pctx.fillStyle = "rgba(147,197,253,0.8)";
      for (i = 0; i < parts.length; i++) {
        a = parts[i];
        pctx.beginPath(); pctx.arc(a.x, a.y, a.r, 0, Math.PI * 2); pctx.fill();
      }
      rafId = requestAnimationFrame(pDraw);
    }
    function pStart(){ if (!rafId) rafId = requestAnimationFrame(pDraw); }
    function pStop(){ if (rafId) { cancelAnimationFrame(rafId); rafId = null; } }
    pResize(); pStart();
    window.addEventListener("resize", pResize);
    document.addEventListener("visibilitychange", function(){ if (document.hidden) pStop(); else pStart(); });
  }

  /* Floating shapes with mouse parallax in the hero */
  if (!reduced && !smallScreen) {
    var heroEl = document.querySelector(".hero");
    if (heroEl) {
      var SHAPES = [
        { c: "ring", s: 26, top: "4%", side: "insetInlineStart", at: "5%", d: 0.7 },
        { c: "dot", s: 11, top: "10%", side: "insetInlineEnd", at: "8%", d: 1.4 },
        { c: "plus", s: 18, top: "40%", side: "insetInlineStart", at: "2.5%", d: 1 },
        { c: "tri", s: 0, top: "36%", side: "insetInlineEnd", at: "3.5%", d: 0.9 },
        { c: "dot", s: 8, bottom: "16%", side: "insetInlineStart", at: "9%", d: 1.8 },
        { c: "ring", s: 17, bottom: "9%", side: "insetInlineEnd", at: "11%", d: 0.6 },
        { c: "plus", s: 14, top: "60%", side: "insetInlineStart", at: "13%", d: 1.3 }
      ];
      SHAPES.forEach(function(sh, i){
        var el = document.createElement("span");
        el.className = "float-shape " + sh.c;
        el.setAttribute("aria-hidden", "true");
        if (sh.s) { el.style.width = sh.s + "px"; el.style.height = sh.s + "px"; }
        if (sh.top) el.style.top = sh.top;
        if (sh.bottom) el.style.bottom = sh.bottom;
        el.style[sh.side] = sh.at;
        el.style.setProperty("--depth", sh.d);
        el.style.animationDelay = (i * 0.7) + "s";
        el.style.animationDuration = (5.5 + i * 0.6) + "s";
        heroEl.appendChild(el);
      });
      if (finePointer) {
        heroEl.addEventListener("pointermove", function(e){
          var r = heroEl.getBoundingClientRect();
          var px = ((e.clientX - r.left) / r.width - 0.5) * 36;
          var py = ((e.clientY - r.top) / r.height - 0.5) * 24;
          heroEl.style.setProperty("--px", px.toFixed(1) + "px");
          heroEl.style.setProperty("--py", py.toFixed(1) + "px");
        });
      }
    }
  }

  /* Text scramble decode effect on headings (desktop only) */
  if (!reduced && !smallScreen) {
    var CHARSETS = {
      en: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#@%&",
      fa: "ابپتثجچحخدذرزژسشصضطظعغفقکلمنوهی",
      ja: "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホ",
      ru: "АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЭЮЯабвгдежзийклмнопрстуфхцчшэюя"
    };
    var chars = CHARSETS[lang] || CHARSETS.en;
    function scramble(el){
      if (!el || el.dataset.scrambled) return;
      el.dataset.scrambled = "1";
      var nodes = [];
      (function walk(node){
        if (node.nodeType === 3 && node.textContent.trim()) nodes.push({ n: node, o: node.textContent });
        else Array.prototype.forEach.call(node.childNodes || [], walk);
      })(el);
      var total = 0;
      nodes.forEach(function(x){ total += x.o.replace(/\s/g, "").length; });
      if (!total) return;
      var frame = 0, frames = 24;
      var iv = setInterval(function(){
        frame++;
        var done = Math.floor(total * frame / frames);
        var counter = 0;
        nodes.forEach(function(x){
          var out = "";
          for (var i = 0; i < x.o.length; i++) {
            var ch = x.o[i];
            if (ch === " " || ch === "\n" || ch === "\t") { out += ch; continue; }
            out += (counter < done) ? ch : chars[Math.floor(Math.random() * chars.length)];
            counter++;
          }
          x.n.textContent = out;
        });
        if (frame >= frames) {
          clearInterval(iv);
          nodes.forEach(function(x){ x.n.textContent = x.o; });
        }
      }, 28);
    }
    setTimeout(function(){ scramble(document.querySelector("h1")); }, 350);
    if ("IntersectionObserver" in window) {
      var h2io = new IntersectionObserver(function(entries){
        entries.forEach(function(en){ if (en.isIntersecting) { scramble(en.target); h2io.unobserve(en.target); } });
      }, { threshold: 0.4 });
      document.querySelectorAll("h2").forEach(function(h){ h2io.observe(h); });
    }
  }

  /* Second marquee running in reverse, before the download section */
  var mq = document.querySelector(".marquee");
  if (mq) {
    var mqClone = mq.cloneNode(true);
    mqClone.classList.add("reverse");
    var dlSection = document.getElementById("download");
    if (dlSection && dlSection.parentNode) dlSection.parentNode.insertBefore(mqClone, dlSection);
  }

  /* Magnetic primary buttons */
  if (!reduced && finePointer) {
    document.querySelectorAll(".btn-primary").forEach(function(btn){
      btn.addEventListener("pointermove", function(e){
        var r = btn.getBoundingClientRect();
        var dx = (e.clientX - (r.left + r.width / 2)) * 0.16;
        var dy = (e.clientY - (r.top + r.height / 2)) * 0.28;
        btn.style.transform = "translate(" + dx.toFixed(1) + "px," + dy.toFixed(1) + "px)";
      });
      btn.addEventListener("pointerleave", function(){ btn.style.transform = ""; });
    });
  }

  /* Click ripple on buttons */
  document.querySelectorAll(".btn").forEach(function(btn){
    btn.addEventListener("click", function(e){
      var r = btn.getBoundingClientRect();
      var rip = document.createElement("span");
      rip.className = "ripple";
      var size = Math.max(r.width, r.height) * 1.1;
      rip.style.width = size + "px"; rip.style.height = size + "px";
      rip.style.left = (e.clientX - r.left - size / 2) + "px";
      rip.style.top = (e.clientY - r.top - size / 2) + "px";
      btn.appendChild(rip);
      setTimeout(function(){ rip.remove(); }, 700);
    });
  });

  /* Particle burst at a point */
  function burst(x, y){
    if (reduced) return;
    var colors = ["#60a5fa", "#a78bfa", "#22d3ee", "#34d399"];
    for (var i = 0; i < 14; i++) {
      var dot = document.createElement("span");
      dot.className = "burst-dot";
      dot.style.background = colors[i % colors.length];
      dot.style.color = colors[i % colors.length];
      dot.style.left = x + "px"; dot.style.top = y + "px";
      document.body.appendChild(dot);
      var ang = (i / 14) * Math.PI * 2 + Math.random() * 0.4;
      var dist = 42 + Math.random() * 46;
      var dx = Math.cos(ang) * dist, dy = Math.sin(ang) * dist - 18;
      var anim = dot.animate([
        { transform: "translate(-50%,-50%) scale(1)", opacity: 1 },
        { transform: "translate(calc(-50% + " + dx + "px), calc(-50% + " + dy + "px)) scale(0.15)", opacity: 0 }
      ], { duration: 650 + Math.random() * 200, easing: "cubic-bezier(.17,.67,.35,1)" });
      anim.onfinish = (function(d){ return function(){ d.remove(); }; })(dot);
    }
  }
  document.querySelectorAll(".btn-primary").forEach(function(btn){
    btn.addEventListener("click", function(e){ burst(e.clientX, e.clientY); });
  });

  /* Back to top button */
  var toTop = document.createElement("button");
  toTop.className = "to-top";
  toTop.setAttribute("aria-label", t.top || "Back to top");
  toTop.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5m0 0-6 6m6-6 6 6"/></svg>';
  document.body.appendChild(toTop);
  toTop.addEventListener("click", function(){ window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" }); });
  window.addEventListener("scroll", function(){
    toTop.classList.toggle("show", (window.scrollY || 0) > 650);
  }, { passive: true });

  /* Gentle scroll parallax on the hero screenshot */
  var heroFrame = document.querySelector(".shot-frame");
  if (heroFrame && !reduced && !smallScreen) {
    window.addEventListener("scroll", function(){
      var y = window.scrollY || 0;
      if (y < 1000) heroFrame.style.translate = "0px " + (y * 0.05).toFixed(1) + "px";
    }, { passive: true });
  }

  /* Lightbox for screenshots */
  var lbItems = [];
  var heroImg = document.querySelector(".shot-frame img");
  if (heroImg) lbItems.push({ src: heroImg.getAttribute("src"), alt: heroImg.alt });
  document.querySelectorAll("figure.shot").forEach(function(fig){
    var im = fig.querySelector("img");
    var cap = fig.querySelector("figcaption");
    if (im) lbItems.push({ src: im.getAttribute("src"), alt: im.alt, cap: cap ? cap.textContent.trim() : im.alt, el: fig });
  });
  if (lbItems.length) {
    var lb = document.createElement("div");
    lb.className = "lightbox";
    lb.setAttribute("role", "dialog");
    lb.setAttribute("aria-modal", "true");
    lb.innerHTML = '<button class="lb-btn lb-close" aria-label="' + (t.lbClose || "Close") + '">✕</button>' +
      '<button class="lb-btn lb-prev" aria-label="' + (t.lbPrev || "Previous") + '">‹</button>' +
      '<figure><img alt=""><figcaption></figcaption></figure>' +
      '<button class="lb-btn lb-next" aria-label="' + (t.lbNext || "Next") + '">›</button>';
    document.body.appendChild(lb);
    var lbImg = lb.querySelector("img"), lbCap = lb.querySelector("figcaption"), idx = 0;
    function lbShow(i){
      idx = (i + lbItems.length) % lbItems.length;
      lbImg.src = lbItems[idx].src;
      lbImg.alt = lbItems[idx].alt || "";
      lbCap.textContent = lbItems[idx].cap || lbItems[idx].alt || "";
    }
    function lbOpen(i){ lbShow(i); lb.classList.add("open"); document.body.style.overflow = "hidden"; }
    function lbCloseFn(){ lb.classList.remove("open"); document.body.style.overflow = ""; }
    lb.querySelector(".lb-close").addEventListener("click", lbCloseFn);
    lb.querySelector(".lb-prev").addEventListener("click", function(){ lbShow(idx - 1); });
    lb.querySelector(".lb-next").addEventListener("click", function(){ lbShow(idx + 1); });
    lb.addEventListener("click", function(e){ if (e.target === lb) lbCloseFn(); });
    document.addEventListener("keydown", function(e){
      if (!lb.classList.contains("open")) return;
      if (e.key === "Escape") lbCloseFn();
      if (e.key === "ArrowLeft") lbShow(idx - 1);
      if (e.key === "ArrowRight") lbShow(idx + 1);
    });
    lbItems.forEach(function(it, i){
      var target = it.el || (heroImg ? heroImg.parentNode : null);
      if (target) target.addEventListener("click", function(){ lbOpen(i); });
    });
  }

  /* Documentation: sidebar scrollspy and live search filter */
  var spyLinks = {};
  document.querySelectorAll('.docs-side a[href^="#"]').forEach(function(a){ spyLinks[a.getAttribute("href").slice(1)] = a; });
  if (Object.keys(spyLinks).length && !reduced) {
    var spySections = Array.prototype.slice.call(document.querySelectorAll(".doc-section[id]"));
    var spyTicking = false;
    function spyUpdate(){
      var current = null;
      spySections.forEach(function(sec){
        if (sec.classList.contains("hide")) return;
        if (sec.getBoundingClientRect().top <= 190) current = sec;
      });
      if (!current) {
        for (var i = 0; i < spySections.length; i++) {
          if (!spySections[i].classList.contains("hide")) { current = spySections[i]; break; }
        }
      }
      Object.keys(spyLinks).forEach(function(k){ spyLinks[k].classList.remove("active"); });
      if (current && spyLinks[current.id]) spyLinks[current.id].classList.add("active");
      spyTicking = false;
    }
    window.addEventListener("scroll", function(){
      if (spyTicking) return;
      spyTicking = true;
      setTimeout(function(){ spyUpdate(); }, 120);
    }, { passive: true });
    spyUpdate();
  }
  var docsSearch = document.getElementById("docs-search");
  if (docsSearch) {
    docsSearch.addEventListener("input", function(){
      var q = docsSearch.value.trim().toLowerCase();
      document.querySelectorAll(".doc-section").forEach(function(sec){
        var match = !q || sec.textContent.toLowerCase().indexOf(q) !== -1;
        sec.classList.toggle("hide", !match);
        var link = spyLinks[sec.id];
        if (link) link.classList.toggle("hide", !match);
      });
    });
  }
})();
