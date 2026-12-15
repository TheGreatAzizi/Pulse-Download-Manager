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
      function done(){ showToast(t.copied); }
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

  document.querySelectorAll("[data-lang-link]").forEach(function(a){
    a.addEventListener("click", function(){
      if (window.location.hash) {
        a.href = a.href.split("#")[0] + window.location.hash;
      }
    });
  });

  var yearEl = document.querySelector("[data-year]");
  if (yearEl) yearEl.textContent = new Date().getFullYear();

  var revealEls = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(function(entries){
      entries.forEach(function(en){
        if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); }
      });
    }, { threshold: 0.08 });
    revealEls.forEach(function(el){ io.observe(el); });
  } else {
    revealEls.forEach(function(el){ el.classList.add("in"); });
  }
})();
