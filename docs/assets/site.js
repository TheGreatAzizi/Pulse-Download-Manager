(function(){
  var REPO = "TheGreatAzizi/Pulse-Download-Manager";
  var L = {
    en: { latest: "Latest release", copied: "Address copied", fail: "Copy failed, select the address manually", platforms: "Windows · macOS · Linux · Android · Browser extension" },
    fa: { latest: "آخرین انتشار", copied: "آدرس کپی شد", fail: "کپی نشد، آدرس را دستی انتخاب کنید", platforms: "Windows · macOS · Linux · Android · افزونه مرورگر" },
    ja: { latest: "最新リリース", copied: "アドレスをコピーしました", fail: "コピーできません、手動で選択してください", platforms: "Windows · macOS · Linux · Android · ブラウザ拡張機能" },
    ru: { latest: "Последний релиз", copied: "Адрес скопирован", fail: "Не удалось скопировать, выберите адрес вручную", platforms: "Windows · macOS · Linux · Android · расширение браузера" }
  };
  var lang = (document.documentElement.lang || "en").split("-")[0];
  var t = L[lang] || L.en;
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var finePointer = window.matchMedia("(pointer: fine)").matches;

  /* Latest release assets */
  var patterns = {
    setup: /Setup.*\.exe$/i,
    macos: /macos.*\.dmg$/i,
    linux: /\.AppImage$/i,
    android: /android\.apk$/i,
    chrome: /Chrome-Extension.*\.zip$/i,
    firefox: /Firefox-Extension.*\.zip$/i
  };
  fetch("https://api.github.com/repos/" + REPO + "/releases/latest", { headers: { "Accept": "application/vnd.github+json" } })
    .then(function(r){ return r.ok ? r.json() : null; })
    .then(function(rel){
      if (!rel) return;
      (rel.assets || []).forEach(function(asset){
        Object.keys(patterns).forEach(function(key){
          if (patterns[key].test(asset.name)) {
            document.querySelectorAll('[data-asset="' + key + '"]').forEach(function(el){
              el.href = asset.browser_download_url;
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

    /* Spotlight highlight on cards */
    document.querySelectorAll(".card, .dl-card").forEach(function(card){
      card.addEventListener("pointermove", function(e){
        var r = card.getBoundingClientRect();
        card.style.setProperty("--mx", ((e.clientX - r.left) / r.width * 100) + "%");
        card.style.setProperty("--my", ((e.clientY - r.top) / r.height * 100) + "%");
      });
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
})();
