/* Pulse docs assistant: offline answers built from the Pulse documentation. */
(function () {
  'use strict';

  var LANGS = ['en', 'fa', 'ja', 'ru'];
  var htmlLang = (document.documentElement.getAttribute('lang') || 'en').split('-')[0].toLowerCase();
  var PAGE_LANG = LANGS.indexOf(htmlLang) >= 0 ? htmlLang : 'en';
  var IS_DOCS_PAGE = !!document.querySelector('.docs-layout, .docs-content .doc-section');
  var GITHUB_REPO = 'https://github.com/TheGreatAzizi/Pulse-Download-Manager';

  var scriptEl = document.currentScript;
  if (!scriptEl) {
    var scriptList = document.getElementsByTagName('script');
    for (var si = scriptList.length - 1; si >= 0; si--) {
      if (/assets\/chat\.js(\?|$)/.test(scriptList[si].src || '')) { scriptEl = scriptList[si]; break; }
    }
  }
  var assetBase = '';
  try {
    assetBase = new URL('.', scriptEl ? scriptEl.src : window.location.href).href;
  } catch (e) {
    assetBase = window.location.href.replace(/[^/]*$/, '');
  }

  var UI = {
    en: {
      title: 'Pulse Docs Assistant',
      subtitle: 'Answers from the documentation',
      toggle: 'Ask Pulse',
      close: 'Close chat',
      placeholder: 'Ask about Pulse...',
      send: 'Send question',
      greeting: "Hi! I'm the Pulse docs assistant. Ask me about installing Pulse, downloads, the browser extension, Android, USB tools or anything else in the documentation.",
      suggestions: [
        'How do I install Pulse?',
        'How do I download a YouTube video?',
        'How do I write an ISO to a USB drive?',
        'The browser extension says Offline'
      ],
      thinking: 'Searching the docs...',
      sources: 'Sources',
      closest: 'Closest sections',
      noMatch: "I couldn't find a clear answer to that in the documentation. Try rephrasing the question, or open one of these sections:",
      empty: 'Type a question about Pulse first.',
      error: 'The documentation index could not load. You can open the documentation directly:',
      openDocs: 'Open documentation',
      thanks: "You're welcome! Ask me anything else about Pulse.",
      help: 'I answer questions using the Pulse documentation: installation, direct downloads, video and audio, streams, torrents, FTP, the browser extension, Android, Pulse Share, proxy, settings and troubleshooting.',
      note: 'Answers come from the <a href="{docs}">documentation</a>. Still stuck? <a href="{issues}" target="_blank" rel="noopener">Report an issue</a>.'
    },
    fa: {
      title: 'دستیار مستندات Pulse',
      subtitle: 'پاسخ از روی مستندات',
      toggle: 'از Pulse بپرس',
      close: 'بستن گفتگو',
      placeholder: 'درباره Pulse بپرسید...',
      send: 'ارسال پرسش',
      greeting: 'سلام! من دستیار مستندات Pulse هستم. درباره نصب Pulse، دانلود، افزونه مرورگر، Android، ابزار USB یا هر بخش دیگر مستندات بپرسید.',
      suggestions: [
        'چطور Pulse را نصب کنم؟',
        'چطور ویدیوی یوتیوب دانلود کنم؟',
        'چطور ISO را روی فلش USB بنویسم؟',
        'افزونه مرورگر Offline نشان می‌دهد'
      ],
      thinking: 'جستجو در مستندات...',
      sources: 'منابع',
      closest: 'نزدیک‌ترین بخش‌ها',
      noMatch: 'پاسخ روشنی برای این سوال در مستندات پیدا نکردم. عبارت دیگری را امتحان کنید یا یکی از این بخش‌ها را باز کنید:',
      empty: 'اول یک سوال درباره Pulse بنویسید.',
      error: 'فهرست مستندات بارگذاری نشد. می‌توانید مستندات را مستقیم باز کنید:',
      openDocs: 'باز کردن مستندات',
      thanks: 'خواهش می‌کنم! هر سوال دیگری درباره Pulse داشتید بپرسید.',
      help: 'من با استفاده از مستندات Pulse به سوال‌ها جواب می‌دهم: نصب، دانلود مستقیم، ویدیو و صدا، استریم، تورنت، FTP، افزونه مرورگر، Android، Pulse Share، پروکسی، تنظیمات و عیب‌یابی.',
      note: 'پاسخ‌ها از <a href="{docs}">مستندات</a> می‌آیند. مشکل هنوز باقی است؟ <a href="{issues}" target="_blank" rel="noopener">گزارش مشکل</a>.'
    },
    ja: {
      title: 'Pulse ドキュメントアシスタント',
      subtitle: 'ドキュメントから回答します',
      toggle: 'Pulse に質問',
      close: 'チャットを閉じる',
      placeholder: 'Pulse について質問する...',
      send: '質問を送信',
      greeting: 'こんにちは。Pulse のドキュメントアシスタントです。Pulse のインストール、ダウンロード、ブラウザ拡張機能、Android、USB ツールなど、ドキュメントの内容について質問してください。',
      suggestions: [
        'Pulse のインストール方法は？',
        'YouTube 動画のダウンロード方法は？',
        'ISO を USB ドライブに書き込むには？',
        'ブラウザ拡張機能がオフラインと表示される'
      ],
      thinking: 'ドキュメントを検索中...',
      sources: '出典',
      closest: '関連するセクション',
      noMatch: 'ドキュメントから明確な回答を見つけられませんでした。質問を言い換えるか、次のセクションを開いてください:',
      empty: 'まず Pulse についての質問を入力してください。',
      error: 'ドキュメントの索引を読み込めませんでした。ドキュメントを直接開いてください:',
      openDocs: 'ドキュメントを開く',
      thanks: 'どういたしまして。Pulse について他に質問があればどうぞ。',
      help: 'Pulse のドキュメントを使って、インストール、直接ダウンロード、動画と音声、ストリーム、トレント、FTP、ブラウザ拡張機能、Android、Pulse Share、プロキシ、設定、トラブルシューティングに回答します。',
      note: '回答は<a href="{docs}">ドキュメント</a>に基づいています。解決しない場合は<a href="{issues}" target="_blank" rel="noopener">Issue を報告</a>してください。'
    },
    ru: {
      title: 'Помощник по документации Pulse',
      subtitle: 'Отвечает по документации',
      toggle: 'Спросить Pulse',
      close: 'Закрыть чат',
      placeholder: 'Спросите о Pulse...',
      send: 'Отправить вопрос',
      greeting: 'Здравствуйте! Я помощник по документации Pulse. Спрашивайте об установке Pulse, загрузках, расширении браузера, Android, инструментах USB и о других разделах документации.',
      suggestions: [
        'Как установить Pulse?',
        'Как скачать видео с YouTube?',
        'Как записать ISO на USB-накопитель?',
        'Расширение браузера показывает Offline'
      ],
      thinking: 'Поиск по документации...',
      sources: 'Источники',
      closest: 'Ближайшие разделы',
      noMatch: 'Не удалось найти однозначный ответ в документации. Попробуйте переформулировать вопрос или откройте один из разделов:',
      empty: 'Сначала введите вопрос о Pulse.',
      error: 'Не удалось загрузить указатель документации. Откройте документацию напрямую:',
      openDocs: 'Открыть документацию',
      thanks: 'Пожалуйста! Спрашивайте, если нужно узнать что-то ещё о Pulse.',
      help: 'Я отвечаю по документации Pulse на вопросы об установке, прямых загрузках, видео и аудио, потоках, торрентах, FTP, расширении браузера, Android, Pulse Share, прокси, настройках и устранении неполадок.',
      note: 'Ответы основаны на <a href="{docs}">документации</a>. Не помогло? <a href="{issues}" target="_blank" rel="noopener">Сообщите о проблеме</a>.'
    }
  };

  function docsPageHref(targetLang) {
    if (targetLang === PAGE_LANG) {
      return IS_DOCS_PAGE ? './' : 'docs/';
    }
    var up = PAGE_LANG === 'en'
      ? (IS_DOCS_PAGE ? '../' : '')
      : (IS_DOCS_PAGE ? '../../' : '../');
    var path = targetLang === 'en' ? 'docs/' : targetLang + '/docs/';
    return up + path;
  }

  function docsHref(targetLang, sectionId) {
    return docsPageHref(targetLang) + '#' + sectionId;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function noteHtml(lang) {
    var u = UI[lang] || UI.en;
    return u.note
      .replace(/\{docs\}/g, docsPageHref(lang))
      .replace(/\{issues\}/g, GITHUB_REPO + '/issues');
  }

  /* ---------- Text normalization and tokenization ---------- */

  function makeSet(words) {
    var o = {};
    for (var i = 0; i < words.length; i++) {
      var w = normalize(words[i]);
      if (w) o[w] = 1;
    }
    return o;
  }

  var STOP = {
    en: makeSet(('a an the and or but if then than that this these those is are was were be been being am do does did doing have has had i me my we our you your he she it its they them their to of in on at for with from by as about into over after before under again further once here there when where why how what which who whom can could should would will just also very more most some any all each every no not only own same so too s t don now up out off ' +
      'whats hows im ive youre dont doesnt didnt isnt arent wasnt werent wont cant couldnt shouldnt wouldnt lets').split(/\s+/)),
    fa: makeSet(('و در به از که این آن را برای با است هست بود شد شده می‌شود نمی‌شود شود شوند کرد کردن کند کنم کنی کنید ' +
      'چه چی چگونه چطور چرا کجا آیا من تو او ما شما آنها ایشان روی هم یا تا بر بدون بعد قبل درباره ها های هایی یک دو سه نه بله ولی اما اگر چون لطفا سلام ممنون می‌خواهم می‌خوام ' +
      'میشه می‌شه باید نباید دارد دارند بودم بودند بشه بشود').split(/\s+/)),
    ja: makeSet(('です ます する した して こと もの ため この その あの どの どう 何 どこ なぜ について 場合 方法 とき から まで より など また そして できる でき あり ある いる なる なり 必要 可能 教えて ください 下さい やり方 知りたい お願い').split(/\s+/)),
    ru: makeSet(('и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себе ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между это').split(/\s+/))
  };

  function normalize(s) {
    s = String(s == null ? '' : s);
    if (s.normalize) {
      try { s = s.normalize('NFKC'); } catch (e) {}
    }
    s = s.toLowerCase();
    s = s.replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '');
    s = s.replace(/\u200c|\u200d/g, '');
    s = s.replace(/[يىئ]/g, 'ی').replace(/ك/g, 'ک')
      .replace(/[أإآٱ]/g, 'ا').replace(/ؤ/g, 'و').replace(/ة/g, 'ه').replace(/ۀ/g, 'ه');
    s = s.replace(/[\u064b-\u065f\u0670]/g, '');
    s = s.replace(/ё/g, 'е').replace(/[’'`´]/g, '');
    s = s.replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
    s = s.replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); });
    s = s.replace(/[\u2010\u2011\u2012\u2013\u2014\u2015]/g, ' ');
    s = s.replace(/[،؛؟«»“”]/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  function stemEn(w) {
    if (!/^[a-z]+$/.test(w) || w.length <= 2) return w;
    var rules = [
      ['ational', 'ate'], ['ations', ''], ['ation', ''],
      ['izations', 'ize'], ['ization', 'ize'],
      ['ments', ''], ['ment', ''],
      ['ingly', ''], ['ing', ''], ['edly', ''], ['ed', ''],
      ['ies', 'y'], ['ied', 'y'],
      ['ness', ''], ['ities', 'ity'],
      ['ally', 'al'], ['ly', ''],
      ['ers', ''], ['er', ''],
      ['es', ''], ['s', '']
    ];
    for (var i = 0; i < rules.length; i++) {
      var suf = rules[i][0];
      if (w.length > suf.length + 1 && w.slice(-suf.length) === suf) {
        w = w.slice(0, -suf.length) + rules[i][1];
        break;
      }
    }
    if (w.length >= 3 && /e$/.test(w)) w = w.slice(0, -1);
    if (w.length > 4 && /(.)\1$/.test(w) && !/[lsz]$/.test(w)) w = w.slice(0, -1);
    return w;
  }

  function stemRu(w) {
    if (w.length <= 3) return w;
    var sufs = ['иями', 'ями', 'ами', 'ией', 'иях', 'ях', 'ах', 'ов', 'ев', 'ей', 'ий', 'ый', 'ой', 'ая', 'яя', 'ое', 'ее', 'ые', 'ие', 'ую', 'юю', 'ом', 'ем', 'ам', 'ям', 'у', 'ю', 'а', 'я', 'ы', 'и', 'о', 'е', 'ь'];
    for (var i = 0; i < sufs.length; i++) {
      var suf = sufs[i];
      if (w.length > suf.length + 2 && w.slice(-suf.length) === suf) {
        w = w.slice(0, -suf.length);
        break;
      }
    }
    return w;
  }

  function stemFa(w) {
    if (w.length <= 2) return w;
    if (w.indexOf('نمی') === 0 && w.length > 5) w = w.slice(3);
    else if (w.indexOf('می') === 0 && w.length > 4) w = w.slice(2);
    var sufs = ['هایی', 'هایم', 'هایت', 'هایش', 'های', 'ها', 'مان', 'تان', 'شان', 'ات', 'ام', 'اش', 'م', 'ت', 'ش', 'ی'];
    for (var i = 0; i < sufs.length; i++) {
      var suf = sufs[i];
      if (w.length > suf.length + 2 && w.slice(-suf.length) === suf) {
        w = w.slice(0, -suf.length);
        break;
      }
    }
    return w;
  }

  function stem(lang, w) {
    if (lang === 'en') return stemEn(w);
    if (lang === 'ru') return stemRu(w);
    if (lang === 'fa') return stemFa(w);
    return w;
  }

  function isStop(w, lang) {
    if (/^[a-z0-9]+$/.test(w) && STOP.en[w]) return true;
    return !!(STOP[lang] && STOP[lang][w]);
  }

  var JA_SEG = null;
  try {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      JA_SEG = new Intl.Segmenter('ja', { granularity: 'word' });
    }
  } catch (e) {}

  function rawWords(text, lang) {
    var s = normalize(text);
    var out = [];
    var m;
    if (lang === 'ja') {
      if (JA_SEG) {
        var parts = JA_SEG.segment(s);
        for (var part of parts) {
          if (!part.isWordLike) continue;
          var wj = part.segment;
          if (/^[a-z0-9]+$/.test(wj)) {
            if (wj.length < 2 || STOP.en[wj]) continue;
            out.push(wj);
            continue;
          }
          if (wj.length < 2 || STOP.ja[wj]) continue;
          out.push(wj);
        }
        return out;
      }
      var reJa = /[a-z0-9]+|[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]+/g;
      while ((m = reJa.exec(s))) {
        var wj = m[0];
        if (/^[a-z0-9]+$/.test(wj)) {
          if (wj.length < 2 || STOP.en[wj]) continue;
          out.push(wj);
          continue;
        }
        if (wj.length < 2) continue;
        if (wj.length === 2) {
          if (!STOP.ja[wj]) out.push(wj);
          continue;
        }
        for (var i = 0; i < wj.length - 1; i++) {
          var bg = wj.slice(i, i + 2);
          if (!STOP.ja[bg]) out.push(bg);
        }
        if (wj.length <= 10 && !STOP.ja[wj]) out.push(wj);
      }
      return out;
    }
    var re = /[a-z0-9]+|[\u00c0-\u024f]+|[\u0400-\u04ff]+|[\u0600-\u06ff]+/g;
    while ((m = re.exec(s))) {
      var w = m[0];
      if (w.length < 2 && !/[0-9]/.test(w)) continue;
      if (isStop(w, lang)) continue;
      out.push(w);
    }
    return out;
  }

  function tokenize(text, lang) {
    var raw = rawWords(text, lang);
    if (lang === 'ja') return raw;
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var w = raw[i];
      out.push(w);
      var st = stem(lang, w);
      if (st && st !== w) out.push(st);
    }
    return out;
  }

  function countTf(tokens) {
    var tf = {};
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      tf[t] = (tf[t] || 0) + 1;
    }
    return tf;
  }

  /* ---------- Synonyms and topic hints ---------- */

  var SYN = {
    en: {
      slow: ['speed', 'limit', 'connection', 'bandwidth'],
      slower: ['slow', 'speed', 'limit'],
      stuck: ['pause', 'resume', 'retry', 'troubleshooting'],
      freeze: ['stuck', 'pause', 'troubleshooting'],
      freezing: ['stuck', 'pause', 'troubleshooting'],
      crash: ['error', 'troubleshooting'],
      crashes: ['error', 'troubleshooting'],
      broken: ['error', 'fix', 'troubleshooting'],
      cant: ['error', 'troubleshooting'],
      cannot: ['error', 'troubleshooting'],
      error: ['fail', 'problem', 'troubleshooting'],
      errors: ['error', 'fail', 'problem'],
      fail: ['error', 'retry', 'troubleshooting'],
      failed: ['error', 'retry', 'troubleshooting'],
      fails: ['error', 'retry', 'troubleshooting'],
      fix: ['solve', 'troubleshooting'],
      install: ['installer', 'setup', 'getting started'],
      setup: ['install', 'installer'],
      uninstall: ['remove', 'delete'],
      phone: ['android', 'mobile', 'app'],
      smartphone: ['android', 'mobile', 'phone'],
      mobile: ['android', 'phone'],
      youtube: ['video', 'audio', 'yt-dlp'],
      yt: ['youtube', 'video', 'yt-dlp'],
      mp3: ['audio', 'sound'],
      music: ['audio', 'mp3'],
      movie: ['video', 'youtube'],
      film: ['video', 'youtube'],
      subtitle: ['subtitles', 'captions'],
      subs: ['subtitles', 'captions'],
      thumbnail: ['thumbnails'],
      playlist: ['playlists'],
      speed: ['limit', 'bandwidth', 'connection'],
      limit: ['speed', 'bandwidth'],
      bandwidth: ['speed', 'limit'],
      resume: ['pause', 'continue', 'interrupted'],
      pause: ['resume'],
      folder: ['path', 'directory', 'destination'],
      path: ['folder', 'directory'],
      location: ['folder', 'path'],
      save: ['folder', 'download'],
      saved: ['folder', 'download'],
      where: ['folder', 'path'],
      setting: ['settings', 'options', 'preferences'],
      option: ['settings', 'options', 'preferences'],
      options: ['settings', 'preferences'],
      theme: ['dark', 'light', 'appearance'],
      dark: ['theme', 'appearance'],
      light: ['theme', 'appearance'],
      language: ['translate', 'translation'],
      update: ['upgrade', 'version', 'latest'],
      upgrade: ['update', 'version'],
      version: ['update', 'release'],
      remove: ['uninstall', 'delete'],
      delete: ['remove'],
      usb: ['bootable', 'iso', 'usb drive'],
      flash: ['usb', 'bootable'],
      pendrive: ['usb', 'bootable'],
      iso: ['usb', 'bootable', 'image'],
      boot: ['bootable', 'usb'],
      bootable: ['usb', 'iso'],
      windows: ['smartscreen', 'installer'],
      mac: ['macos', 'gatekeeper'],
      linux: ['appimage', 'fuse'],
      shutdown: ['power', 'shut down', 'off'],
      shut: ['shutdown'],
      share: ['network', 'local', 'lan'],
      lan: ['share', 'network', 'local'],
      transfer: ['share', 'send'],
      torrent: ['magnet', 'seeder', 'peer'],
      magnet: ['torrent'],
      stream: ['hls', 'dash', 'm3u8', 'mpd'],
      hls: ['stream', 'm3u8', 'dash'],
      dash: ['stream', 'mpd', 'hls'],
      extension: ['addon', 'browser', 'chrome', 'firefox', 'edge'],
      addon: ['extension', 'browser'],
      chrome: ['extension', 'browser'],
      firefox: ['extension', 'browser'],
      edge: ['extension', 'browser'],
      offline: ['extension', 'port', '19527'],
      proxy: ['socks', 'vpn', 'socks5'],
      vpn: ['proxy', 'socks'],
      notification: ['alerts', 'sound'],
      backup: ['export', 'restore', 'import'],
      export: ['backup'],
      import: ['restore', 'backup'],
      restore: ['import', 'backup'],
      cookie: ['cookies', 'login', 'bot'],
      cookies: ['cookie', 'login', 'bot'],
      login: ['sign in', 'cookies', 'bot'],
      signin: ['sign in', 'cookies', 'bot'],
      bot: ['cookies', 'login', 'youtube'],
      quality: ['format', 'resolution'],
      format: ['quality', 'resolution'],
      resolution: ['quality', 'format'],
      queue: ['schedule', 'batch'],
      schedule: ['queue', 'timer'],
      retry: ['fail'],
      checksum: ['verify', 'hash']
    },
    fa: {
      'نصب': ['راه‌اندازی', 'نصب'],
      'نصبش': ['نصب'],
      'حذف': ['پاک', 'حذف'],
      'پاک': ['حذف'],
      'گوشی': ['اندروید', 'موبایل'],
      'موبایل': ['اندروید', 'گوشی'],
      'اندروید': ['گوشی', 'موبایل'],
      'یوتیوب': ['ویدیو', 'ویدئو', 'صدا', 'yt-dlp'],
      'ویدیو': ['یوتیوب', 'صدا', 'فیلم'],
      'ویدئو': ['یوتیوب', 'صدا'],
      'فیلم': ['ویدیو', 'یوتیوب'],
      'آهنگ': ['صدا', 'mp3', 'موسیقی'],
      'موسیقی': ['صدا', 'mp3', 'آهنگ'],
      'آهسته': ['سرعت', 'کند'],
      'کند': ['سرعت', 'آهسته'],
      'سرعت': ['محدودیت', 'آهسته', 'کند'],
      'گیر': ['توقف', 'مکث', 'عیب‌یابی'],
      'متوقف': ['توقف', 'مکث'],
      'خراب': ['خطا', 'مشکل', 'عیب‌یابی'],
      'خطا': ['مشکل', 'عیب‌یابی'],
      'مشکل': ['خطا', 'عیب‌یابی'],
      'رفع': ['حل', 'عیب‌یابی'],
      'حل': ['رفع', 'عیب‌یابی'],
      'پوشه': ['مسیر', 'محل', 'ذخیره'],
      'مسیر': ['پوشه', 'محل'],
      'محل': ['پوشه', 'مسیر'],
      'ذخیره': ['پوشه', 'دانلود'],
      'تنظیم': ['تنظیمات', 'گزینه'],
      'تنظیمات': ['گزینه', 'ترجیحات'],
      'گزینه': ['تنظیمات'],
      'تم': ['تاریک', 'روشن', 'ظاهر'],
      'تاریک': ['تم', 'ظاهر'],
      'روشن': ['تم', 'ظاهر'],
      'زبان': ['ترجمه'],
      'ترجمه': ['زبان'],
      'به‌روزرسانی': ['به‌روز', 'نسخه', 'جدید'],
      'به‌روز': ['به‌روزرسانی', 'نسخه'],
      'نسخه': ['به‌روزرسانی', 'انتشار'],
      'فلش': ['usb', 'بوت', 'iso'],
      'یواس‌بی': ['usb', 'فلش', 'بوت'],
      'بوت': ['فلش', 'iso', 'بوت‌شدنی'],
      'بوت‌شدنی': ['بوت', 'iso', 'فلش'],
      'خاموش': ['خاموش‌شدن', 'خاموش‌کردن', 'پاور'],
      'خاموش‌شدن': ['خاموش', 'پاور'],
      'اشتراک': ['شبکه', 'محلی', 'share'],
      'محلی': ['شبکه', 'lan', 'share'],
      'تورنت': ['مگنت', 'بذر'],
      'استریم': ['پخش', 'hls', 'dash'],
      'پخش': ['استریم', 'hls', 'dash'],
      'افزونه': ['مرورگر', 'کروم', 'فایرفاکس'],
      'مرورگر': ['افزونه', 'کروم', 'فایرفاکس'],
      'کروم': ['افزونه', 'مرورگر'],
      'فایرفاکس': ['افزونه', 'مرورگر'],
      'آفلاین': ['افزونه', 'پورت', '19527'],
      'پروکسی': ['socks', 'vpn'],
      'پشتیبان': ['پشتیبان‌گیری', 'خروجی', 'ورودی'],
      'پشتیبان‌گیری': ['پشتیبان', 'خروجی'],
      'خروجی': ['پشتیبان', 'ورودی'],
      'ورودی': ['پشتیبان', 'خروجی'],
      'کوکی': ['کوکی‌ها', 'ورود', 'ربات'],
      'کوکی‌ها': ['کوکی', 'ورود'],
      'ورود': ['کوکی', 'ربات'],
      'ربات': ['کوکی', 'ورود', 'یوتیوب'],
      'کیفیت': ['فرمت', 'رزولوشن'],
      'فرمت': ['کیفیت', 'رزولوشن'],
      'زمان‌بندی': ['صف', 'زمان'],
      'صف': ['زمان‌بندی'],
      'آداپتور': ['چندشبکه', 'شبکه']
    },
    ja: {
      'インストール': ['セットアップ', '導入'],
      'セットアップ': ['インストール'],
      'アンインストール': ['削除'],
      '削除': ['アンインストール'],
      '動画': ['ビデオ', 'youtube', '音声'],
      '音声': ['動画', 'mp3', '音楽'],
      '音楽': ['音声', 'mp3'],
      '遅い': ['速度', '制限'],
      '速度': ['遅い', '制限'],
      '固まる': ['フリーズ', '一時停止', '問題'],
      'フリーズ': ['固まる', '問題'],
      'エラー': ['失敗', '問題', 'トラブル'],
      '失敗': ['エラー', '問題'],
      '問題': ['エラー', 'トラブル', '解決'],
      '直す': ['解決', '修正', '問題'],
      'フォルダ': ['保存先', '場所', 'パス'],
      '保存先': ['フォルダ', '場所'],
      '場所': ['フォルダ', '保存先'],
      '設定': ['オプション', '環境設定'],
      'オプション': ['設定'],
      'テーマ': ['ダーク', 'ライト', '外観'],
      'ダーク': ['テーマ', '外観'],
      'ライト': ['テーマ', '外観'],
      '言語': ['翻訳', '日本語'],
      '更新': ['アップデート', 'バージョン'],
      'アップデート': ['更新', 'バージョン'],
      'バージョン': ['更新', 'リリース'],
      'usb': ['ブート', 'iso', '書き込む'],
      'ブート': ['usb', 'iso', '起動'],
      'iso': ['usb', 'ブート', '書き込む'],
      'フラッシュ': ['usb', 'ブート'],
      'スマホ': ['android', 'アプリ', '携帯'],
      '携帯': ['android', 'スマホ'],
      'アプリ': ['android', 'スマホ'],
      'シャットダウン': ['電源', 'オフ', '終了'],
      '電源': ['シャットダウン', 'オフ'],
      '共有': ['シェア', 'ローカル', 'lan'],
      'シェア': ['共有', 'ローカル'],
      'トレント': ['マグネット', 'シード'],
      'ストリーム': ['hls', 'dash', 'ライブ'],
      '拡張機能': ['拡張', 'ブラウザ', 'chrome', 'firefox'],
      '拡張': ['拡張機能', 'ブラウザ'],
      'ブラウザ': ['拡張機能', 'chrome', 'firefox'],
      'オフライン': ['拡張機能', 'ポート', '接続'],
      'プロキシ': ['socks', 'vpn'],
      'バックアップ': ['復元', 'エクスポート', 'インポート'],
      '復元': ['バックアップ', 'インポート'],
      'エクスポート': ['バックアップ'],
      'インポート': ['復元', 'バックアップ'],
      'クッキー': ['cookie', 'ログイン', 'bot'],
      'ログイン': ['クッキー', 'cookie', 'bot'],
      '画質': ['形式', '解像度'],
      '形式': ['画質', '解像度'],
      '予約': ['スケジュール', 'キュー'],
      'スケジュール': ['予約', 'キュー']
    },
    ru: {
      'установить': ['установка', 'настройка', 'инсталляция'],
      'установка': ['установить', 'настройка'],
      'настроить': ['настройка', 'настройки', 'конфигурация'],
      'удалить': ['удаление', 'деинсталляция'],
      'удаление': ['удалить'],
      'телефон': ['android', 'смартфон', 'приложение'],
      'смартфон': ['android', 'телефон', 'приложение'],
      'андроид': ['android', 'телефон'],
      'ютуб': ['youtube', 'видео', 'ролик'],
      'видео': ['youtube', 'ролик', 'аудио'],
      'ролик': ['видео', 'youtube'],
      'аудио': ['звук', 'музыка', 'mp3'],
      'музыка': ['аудио', 'mp3', 'звук'],
      'звук': ['аудио', 'mp3'],
      'медленно': ['скорость', 'ограничение', 'медленный'],
      'медленный': ['скорость', 'медленно'],
      'скорость': ['ограничение', 'медленно'],
      'зависает': ['завис', 'пауза', 'возобновить', 'проблема'],
      'завис': ['зависает', 'пауза', 'проблема'],
      'ошибка': ['проблема', 'сбой', 'неполадка', 'исправить'],
      'ошибки': ['ошибка', 'проблема'],
      'ошибок': ['ошибка', 'проблема'],
      'ошибку': ['ошибка', 'проблема'],
      'проблема': ['ошибка', 'сбой', 'неполадка', 'исправить'],
      'исправить': ['решение', 'проблема', 'ошибка'],
      'папка': ['путь', 'каталог', 'место', 'сохранение'],
      'папку': ['папка', 'путь', 'каталог'],
      'папке': ['папка', 'путь', 'каталог'],
      'путь': ['папка', 'каталог'],
      'каталог': ['папка', 'путь'],
      'сохранить': ['папка', 'сохранение', 'загрузка'],
      'сохранение': ['папка', 'сохранить'],
      'настройки': ['параметры', 'опции', 'конфигурация'],
      'настройках': ['настройки', 'параметры', 'опции'],
      'настройку': ['настройки', 'параметры', 'опции'],
      'параметры': ['настройки', 'опции'],
      'опции': ['настройки', 'параметры'],
      'тема': ['темная', 'светлая', 'оформление'],
      'темная': ['тема', 'оформление'],
      'светлая': ['тема', 'оформление'],
      'язык': ['перевод', 'локализация'],
      'перевод': ['язык', 'локализация'],
      'обновить': ['обновление', 'версия', 'апдейт'],
      'обновление': ['обновить', 'версия'],
      'версия': ['обновление', 'релиз'],
      'флешка': ['usb', 'загрузочный', 'iso'],
      'флешку': ['usb', 'загрузочный', 'iso'],
      'флешки': ['usb', 'загрузочный', 'iso'],
      'юсб': ['usb', 'флешка', 'загрузочный'],
      'загрузочный': ['usb', 'iso', 'флешка'],
      'загрузочную': ['usb', 'iso', 'загрузочный'],
      'бут': ['загрузочный', 'usb'],
      'выключение': ['выключить', 'питание', 'отключение'],
      'выключить': ['выключение', 'питание'],
      'питание': ['выключение', 'выключить'],
      'обмен': ['поделиться', 'локальная', 'сеть', 'share'],
      'поделиться': ['обмен', 'share', 'сеть'],
      'торрент': ['торренты', 'магнит', 'раздача'],
      'торренты': ['торрент', 'магнит'],
      'поток': ['потоки', 'hls', 'dash', 'стрим'],
      'потоки': ['поток', 'hls', 'dash'],
      'стрим': ['поток', 'hls', 'dash'],
      'расширение': ['дополнение', 'браузер', 'chrome', 'firefox'],
      'расширения': ['расширение', 'дополнение', 'браузер'],
      'дополнение': ['расширение', 'браузер'],
      'браузер': ['расширение', 'chrome', 'firefox'],
      'офлайн': ['расширение', 'порт', 'подключение'],
      'прокси': ['socks', 'vpn'],
      'резервная': ['резервная копия', 'экспорт', 'восстановление'],
      'копия': ['резервная', 'экспорт', 'восстановление'],
      'экспорт': ['резервная', 'бэкап'],
      'импорт': ['восстановление', 'резервная'],
      'восстановление': ['импорт', 'резервная'],
      'куки': ['cookie', 'вход', 'бот'],
      'cookie': ['куки', 'вход', 'бот'],
      'вход': ['куки', 'cookie', 'бот'],
      'бот': ['куки', 'cookie', 'вход'],
      'качество': ['формат', 'разрешение'],
      'формат': ['качество', 'разрешение'],
      'очередь': ['расписание', 'планировщик'],
      'расписание': ['очередь', 'планировщик'],
      'пульс': ['pulse'],
      'пульса': ['pulse'],
      'пульсу': ['pulse'],
      'пульсом': ['pulse'],
      'пульсе': ['pulse']
    }
  };

  /* Normalize synonym keys the same way queries are normalized. */
  Object.keys(SYN).forEach(function (lang) {
    var src = SYN[lang];
    var clean = {};
    Object.keys(src).forEach(function (k) {
      var nk = normalize(k);
      if (nk) clean[nk] = src[k];
    });
    SYN[lang] = clean;
  });

  var HINTS = {
    'getting-started': /install|setup|getting started|quick ?start|first (download|run|start|step)|download folder|save (to|in)|where .*save|auto.?start|launch pulse|what is pulse|about pulse|tell me about pulse|نصب|راه.?اندازی|شروع|اولین|پوشه|ذخیره|درباره pulse|pulse چیست|pulse چیه|インストール|セットアップ|はじめ|最初|初回|保存先|ダウンロード.*場所|自動起動|pulseとは|pulse とは|установ|начало работы|перв|папк|автозапуск|что такое pulse|о pulse/,
    'install-macos': /macos|\bmac\b|gatekeeper|quarantine|\bdmg\b|applications folder|مک|گیت.?کیپر|کوارانتین|نصب.*مک|ゲートキーパー|アプリケーション|карантин|мак/,
    'os-usb': /usb|\biso\b|bootable|operating system|windows 11|ubuntu|fedora|mint|debian|\barch\b|kali|parch|فلش|یواس.?بی|بوت|سیستم.?عامل|پارچ|اوبونتو|فدورا|مینت|دبیان|ارچ|کالی|ویندوز 11|ブート|オペレーティング|書き込|загрузочн|флеш|операционн|запис.*usb/,
    'downloads': /direct download|download link|download links|\bqueue\b|schedule|resume|pause|speed limit|slow|bandwidth|batch|retry|expired|multi.?connection|connection|folder|organize|delete.*file|remove.*file|دانلود مستقیم|لینک|صف|زمان.?بندی|ادامه|مکث|توقف|سرعت|کند|محدودیت|تلاش مجدد|منقضی|پوشه|دسته.?بندی|چند اتصال|حذف|直接ダウンロード|リンク|キュー|スケジュール|再開|一時停止|速度|遅い|制限|再試行|期限切れ|接続|フォルダ|整理|削除|прям.*загруз|ссылк|очеред|расписан|возобнов|пауз|скорост|медлен|лимит|повтор|истек|подключен|папк|сортиров|удал/,
    'video': /youtube|yt.?dlp|video|audio|\bmp3\b|playlist|subtitle|thumbnail|format|quality|resolution|1000|یوتیوب|ویدیو|ویدئو|فیلم|صدا|اهنگ|موسیقی|پلی.?لیست|زیرنویس|تصویر بندانگشتی|کیفیت|فرمت|رزولوشن|سایت|動画|音声|mp3|プレイリスト|字幕|サムネイル|画質|形式|解像度|サイト|ютуб|видео|ролик|аудио|звук|музык|mp3|плейлист|субтитр|обложк|качеств|формат|разрешен|сайт/,
    'streams': /\bhls\b|\bdash\b|m3u8|\bmpd\b|stream|live|manifest|استریم|پخش|لایو|زنده|ストリーム|ライブ|поток|стрим|прям.*эфир/,
    'torrents': /torrent|magnet|seed|peer|watch|rss|nyaa|تورنت|مگنت|بذر|همتا|دیده.?بانی|واچ|نیا|トレント|マグネット|シード|ピア|ウォッチ|nyaa|торрент|магнит|сид|пир|наблюд|nyaa/,
    'ftp': /ftp|افتی.?پی/,
    'extension': /extension|browser|chrome|firefox|edge|takeover|popup|offline|19527|addon|افزونه|مرورگر|کروم|فایرفاکس|ادج|تسخیر|پاپ.?اپ|افلاین|19527|拡張|ブラウザ|chrome|firefox|edge|引き継|ポップアップ|オフライン|19527|расширен|дополнен|браузер|chrome|firefox|edge|перехват|всплыва|офлайн|19527/,
    'android': /android|apk|phone|smartphone|mobile|multi.?link|kotlin|اندروید|گوشی|موبایل|تلفن|چند.?لینک|اپ|android|apk|スマホ|携帯|モバイル|マルチリンク|複数リンク|アプリ|апк|телефон|смартфон|мобильн|нескольк.*ссыл|приложен/,
    'multi-network': /multi.?network|adapter|interface|ethernet|wi.?fi|multiple connections|چند.?شبکه|اداپتور|کارت شبکه|وای.?فای|اینترفیس|マルチネットワーク|アダプター|インターフェース|мульти.?сет|нескольк.*сет|адаптер|интерфейс/,
    'media': /manhwa|nyaa|podcast|asura|rss|مانهوا|نیا|پادکست|اسورا|マンファ|nyaa|ポッドキャスト|アスラ|манхв|nyaa|подкаст|асура/,
    'share': /pulse share|local network|local sharing|\blan\b|\bqr\b|nearby|share|اشتراک|شیر|شبکه محلی|شبکه.?محلی|کیو.?ار|نزدیک|共有|シェア|ローカルネットワーク|近く|обмен|поделит|локальн.*сет|рядом/,
    'github': /github|token|repo|repository|release|issue|گیت.?هاب|توکن|مخزن|انتشار|ایشو|トークン|リポジトリ|リリース|イシュー|токен|репозитор|релиз|выпуск/,
    'proxy': /proxy|socks|vpn|authentication|پروکسی|ساکس|احراز|プロキシ|認証|прокси|авторизац|аутентификац/,
    'usage': /usage|statistics|traffic|history|consumption|data used|مصرف|امار|ترافیک|تاریخچه|استفاده|使用量|統計|通信量|履歴|消費|использован|статистик|трафик|истори|расход/,
    'shutdown': /shutdown|shut down|power off|turn off|countdown|power button|خاموش|پاور|دکمه.*برق|تایمر|シャットダウン|電源|オフに|カウントダウン|выключ|отключ|питани|таймер/,
    'settings': /setting|settings|backup|restore|export|import|notification|tray|minimize|startup|auto.?start|portable|speed limit|checksum|verify|update|upgrade|تنظیمات|تنظیم|پشتیبان|خروجی|ورودی|اعلان|سینی|کوچک|شروع|پرتابل|محدودیت سرعت|چک.?سام|به.?روز|نسخه|設定|バックアップ|復元|エクスポート|インポート|通知|トレイ|最小化|起動|ポータブル|速度制限|チェックサム|更新|バージョン|настройк|параметр|резервн|экспорт|импорт|уведом|трей|сворач|автозапуск|портативн|лимит скорост|контрольн.*сумм|обнов|версия/,
    'troubleshooting': /error|problem|issue|fail|not working|doesn.?t work|not start|won.?t start|not open|stuck|freeze|crash|\bfix\b|broken|offline|403|404|\bbot\b|troubleshoot|cannot|can.?t|appimage|smartscreen|smart screen|sign.?in|bot check|خطا|مشکل|عیب|خراب|کار نمی.?کند|گیر|کرش|افلاین|ربات|عیب.?یابی|رفع|نمی.?شود|نمی.?شه|エラー|問題|失敗|動かない|動か|固ま|フリーズ|クラッシュ|オフライン|ボット|トラブル|直ら|解決|できない|ошибк|проблем|сбой|не работает|не работают|исправ|завис|вылет|офлайн|бот|не получ|не удает|не запуска/,
    'development': /build|from source|source code|develop|compile|contribut|npm|electron|ساخت|سورس|توسعه|کامپایل|مشارکت|بیلد|ビルド|ソース|開発|コンパイル|貢献|сборк|исходник|разработ|компил|вклад|билд/,
    'license': /license|licence|gpl|credit|open source|free|cost|price|لایسنس|مجوز|اعتبار|متن.?باز|رایگان|هزینه|قیمت|ライセンス|クレジット|オープンソース|無料|費用|лиценз|благодар|открыт.*исходн|бесплатн|стоим|цена/
  };

  /* ---------- Index construction ---------- */

  var DATA = window.PULSE_CHAT_DATA = window.PULSE_CHAT_DATA || {};
  var indexCache = {};
  var loadingCallbacks = {};
  var textBox = null;

  function htmlToText(html) {
    if (typeof document === 'undefined') {
      return String(html || '').replace(/<[^>]+>/g, ' ');
    }
    if (!textBox) textBox = document.createElement('div');
    textBox.innerHTML = String(html == null ? '' : html);
    return (textBox.textContent || '').replace(/\u00a0/g, ' ');
  }

  function buildIndex(lang) {
    var data = DATA[lang];
    if (!data || !data.sections) throw new Error('bad chat data: ' + lang);
    var sections = [];
    data.sections.forEach(function (sec, si) {
      var s = {
        id: sec.id, title: sec.title, order: si, blocks: [],
        tf: {}, titleSet: {}, h3Set: {}, len: 0, norm: ''
      };
      var titleToks = tokenize(sec.title, lang);
      titleToks.forEach(function (t) { s.titleSet[t] = 1; });
      var allText = [sec.title];
      var headingText = '';
      var headingToks = [];
      var headingTf = null;
      sec.blocks.forEach(function (b) {
        if (b.k === 'h3') {
          headingText = htmlToText(b.h);
          headingToks = tokenize(headingText, lang);
          headingTf = countTf(headingToks);
          headingToks.forEach(function (t) { s.h3Set[t] = 1; });
          allText.push(headingText);
          return;
        }
        var blk = {
          k: b.k, order: s.blocks.length,
          heading: headingText, headingToks: headingToks, headingTf: headingTf,
          raw: b.h, tf: {}, toks: []
        };
        if (b.k === 'ul' || b.k === 'ol') {
          blk.items = b.h.map(function (html) {
            var text = htmlToText(html);
            var toks = tokenize(text, lang);
            return { h: html, text: text, toks: toks, tf: countTf(toks) };
          });
          blk.items.forEach(function (it) {
            blk.toks = blk.toks.concat(it.toks);
            allText.push(it.text);
          });
          blk.text = blk.items.map(function (it) { return it.text; }).join(' ');
        } else if (b.k === 'table') {
          blk.rows = b.h.map(function (cells) {
            var rowCells = cells.map(function (html) {
              var text = htmlToText(html);
              var toks = tokenize(text, lang);
              return { h: html, text: text, toks: toks, tf: countTf(toks) };
            });
            var toks = [];
            rowCells.forEach(function (c) { toks = toks.concat(c.toks); });
            return {
              cells: rowCells,
              text: rowCells.map(function (c) { return c.text; }).join(' '),
              toks: toks, tf: countTf(toks)
            };
          });
          blk.rows.forEach(function (row) {
            blk.toks = blk.toks.concat(row.toks);
            allText.push(row.text);
          });
          blk.text = blk.rows.map(function (row) { return row.text; }).join(' ');
        } else {
          blk.text = htmlToText(b.h);
          blk.toks = tokenize(blk.text, lang);
          allText.push(blk.text);
        }
        blk.tf = countTf(blk.toks);
        blk.toks.forEach(function (t) { s.tf[t] = (s.tf[t] || 0) + 1; });
        s.blocks.push(blk);
      });
      titleToks.forEach(function (t) { s.tf[t] = (s.tf[t] || 0) + 2; });
      for (var t in s.tf) {
        if (Object.prototype.hasOwnProperty.call(s.tf, t)) s.len += s.tf[t];
      }
      s.norm = normalize(allText.join(' '));
      sections.push(s);
    });
    var df = {};
    var totalLen = 0;
    var N = sections.length;
    sections.forEach(function (s) {
      totalLen += s.len;
      for (var t in s.tf) {
        if (Object.prototype.hasOwnProperty.call(s.tf, t)) df[t] = (df[t] || 0) + 1;
      }
    });
    return { lang: lang, sections: sections, df: df, avgLen: totalLen / (N || 1), N: N || 1 };
  }

  function ensureData(lang, cb) {
    if (DATA[lang]) {
      if (!indexCache[lang]) {
        try { indexCache[lang] = buildIndex(lang); }
        catch (e) { cb(e); return; }
      }
      cb(null);
      return;
    }
    if (loadingCallbacks[lang]) {
      loadingCallbacks[lang].push(cb);
      return;
    }
    loadingCallbacks[lang] = [cb];
    var s = document.createElement('script');
    s.src = assetBase + 'chat-data-' + lang + '.js';
    s.async = true;
    var done = false;
    function finish(err) {
      if (done) return;
      done = true;
      var cbs = loadingCallbacks[lang] || [];
      delete loadingCallbacks[lang];
      if (!err && DATA[lang] && !indexCache[lang]) {
        try { indexCache[lang] = buildIndex(lang); }
        catch (e2) { err = e2; }
      }
      if (!err && !DATA[lang]) err = new Error('chat data missing: ' + lang);
      cbs.forEach(function (fn) { fn(err || null); });
    }
    s.onload = function () { finish(null); };
    s.onerror = function () { finish(new Error('chat data failed: ' + lang)); };
    document.head.appendChild(s);
  }

  /* ---------- Query analysis and search ---------- */

  function analyzeQuery(query, lang) {
    var raw = rawWords(query, lang);
    var terms = {};
    var primary = {};
    var primaryTotal = 0;
    var total = 0;

    function add(t, w, isPrimary) {
      if (!t) return;
      if (!terms[t] || terms[t] < w) terms[t] = w;
      if (isPrimary && !primary[t]) primary[t] = w;
    }

    raw.forEach(function (w) {
      add(w, 1, true);
      var st = stem(lang, w);
      if (st && st !== w) add(st, 1, true);
    });

    var synList = SYN[lang] || {};
    raw.forEach(function (w) {
      var list = synList[w] || null;
      if (!list) {
        var st = stem(lang, w);
        if (st) list = synList[st] || null;
      }
      if (!list) return;
      list.forEach(function (x) {
        tokenize(x, lang).forEach(function (t) { add(t, 0.55, false); });
      });
    });

    Object.keys(primary).forEach(function (t) { primaryTotal += primary[t]; });
    Object.keys(terms).forEach(function (t) { total += terms[t]; });

    return {
      terms: terms, primary: primary,
      primaryTotal: primaryTotal || 1, total: total || 1,
      raw: raw, norm: normalize(query), lang: lang, idf: {}
    };
  }

  var LANG_HINTS = {
    'en:getting-started': /theme|appearance|language/,
    'en:install-macos': /theme|appearance|language/,
    'fa:getting-started': /(?:^|\s)تم(?:\s|$)|زبان|ظاهر/,
    'ja:install-macos': /テーマ|言語|外観/,
    'ru:install-macos': /тема|язык|оформлен|темн|светл/
  };

  function hintFor(sectionId, qNorm, lang) {
    var re = HINTS[sectionId];
    if (re && re.test(qNorm)) return true;
    var lre = LANG_HINTS[lang + ':' + sectionId];
    return !!(lre && lre.test(qNorm));
  }

  function searchIndex(idx, query, lang) {
    var q = analyzeQuery(query, lang);
    var keys = Object.keys(q.terms);
    if (!keys.length) {
      return { q: q, results: [], best: null, confident: false, idfSum: 0 };
    }
    var idfSum = 0;
    keys.forEach(function (t) {
      var df = idx.df[t] || 0;
      var idf = Math.log(1 + (idx.N - df + 0.5) / (df + 0.5));
      q.idf[t] = idf;
      idfSum += idf * q.terms[t];
    });
    if (idfSum <= 0) idfSum = 1;

    var results = [];
    var k1 = 1.4;
    var b = 0.72;
    idx.sections.forEach(function (sec) {
      var score = 0;
      var matched = 0;
      var any = false;
      keys.forEach(function (t) {
        var tf = sec.tf[t] || 0;
        if (!tf) return;
        any = true;
        var w = q.terms[t];
        if (q.primary[t]) matched += w;
        var sat = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * sec.len / idx.avgLen));
        var v = q.idf[t] * w * sat;
        if (sec.titleSet[t]) v *= 1.7;
        if (sec.h3Set[t]) v *= 1.12;
        score += v;
      });
      if (!any) return;
      var coverage = matched / q.primaryTotal;
      score *= 0.72 + 0.28 * coverage;

      var nq = q.norm.replace(/[?.!،؛؟]+$/g, '');
      if (nq.length >= 5 && nq.indexOf(' ') >= 0 && sec.norm.indexOf(nq) >= 0) score *= 1.25;

      var hinted = hintFor(sec.id, q.norm, lang);
      if (hinted) score += Math.max(2.2, idfSum * 0.55);

      var nt = normalize(sec.title);
      if (nt && (q.norm === nt || q.norm.indexOf(nt) >= 0)) score += Math.max(1.5, idfSum * 0.4);

      results.push({ sec: sec, score: score, coverage: coverage, hinted: hinted });
    });

    results.sort(function (a, b2) { return b2.score - a.score; });
    var best = results.length ? results[0] : null;
    var confident = false;
    if (best) {
      confident = best.score >= Math.max(1.3, idfSum * 0.32) && (best.coverage >= 0.2 || best.hinted);
    }
    return { q: q, results: results, idfSum: idfSum, best: best, confident: confident };
  }

  function tfScore(tf, q) {
    var score = 0;
    for (var t in tf) {
      if (!Object.prototype.hasOwnProperty.call(tf, t)) continue;
      var w = q.terms[t];
      if (!w) continue;
      score += q.idf[t] * w * (1 + Math.log(tf[t]));
    }
    return score;
  }

  function scoreTokens(tokens, q) {
    if (!tokens || !tokens.length) return 0;
    return tfScore(countTf(tokens), q);
  }

  function splitSentences(text, lang) {
    var out = [];
    var start = 0;
    var i = 0;
    var n = text.length;
    while (i < n) {
      var ch = text.charAt(i);
      if (ch === '。' || ch === '！' || ch === '？') {
        out.push(text.slice(start, i + 1));
        start = i + 1;
      } else if (ch === '.' || ch === '!' || ch === '?' || ch === '؟') {
        var next = text.charAt(i + 1);
        if (!next || /\s/.test(next)) {
          out.push(text.slice(start, i + 1));
          start = i + 1;
        }
      }
      i++;
    }
    if (start < n) out.push(text.slice(start));
    return out.map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 1; });
  }

  function pickSentences(text, q, lang) {
    var sents = splitSentences(text, lang);
    if (!sents.length) return text;
    var scored = sents.map(function (s, i) {
      return { s: s, i: i, score: scoreTokens(tokenize(s, lang), q) };
    });
    var max = 0;
    scored.forEach(function (x) { if (x.score > max) max = x.score; });
    var picks;
    if (max <= 0) {
      picks = [scored[0]];
    } else {
      picks = scored.filter(function (x) { return x.score >= max * 0.45; })
        .sort(function (a, b) { return b.score - a.score; })
        .slice(0, 2);
      picks.sort(function (a, b) { return a.i - b.i; });
    }
    var out = picks.map(function (x) { return x.s; }).join(' ');
    if (out.length > 520) {
      out = picks[0].s;
      if (out.length > 520) {
        out = out.slice(0, 500).replace(/\s+\S*$/, '') + '…';
      }
    }
    return out;
  }

  function renderBlock(b, q, idx) {
    var blk = b.blk;
    if (blk.k === 'p' || blk.k === 'note') {
      if (blk.text.length <= 380) return '<p>' + blk.raw + '</p>';
      return '<p>' + escapeHtml(pickSentences(blk.text, q, idx.lang)) + '</p>';
    }
    if (blk.k === 'pre') {
      return '<pre><code>' + blk.raw + '</code></pre>';
    }
    if (blk.k === 'ul' || blk.k === 'ol') {
      var items = blk.items.map(function (it, i) {
        return { it: it, i: i, score: tfScore(it.tf, q) };
      });
      var max = 0;
      items.forEach(function (x) { if (x.score > max) max = x.score; });
      if (max <= 0) return '';
      var picks;
      if (blk.k === 'ol' && blk.items.length <= 7) {
        picks = items.slice();
      } else {
        picks = items.filter(function (x) { return x.score >= max * 0.3; })
          .sort(function (a, b2) { return b2.score - a.score; })
          .slice(0, blk.k === 'ol' ? 5 : 4);
        picks.sort(function (a, b2) { return a.i - b2.i; });
      }
      if (!picks.length) return '';
      var tag = blk.k === 'ol' ? 'ol' : 'ul';
      return '<' + tag + '>' + picks.map(function (x) { return '<li>' + x.it.h + '</li>'; }).join('') + '</' + tag + '>';
    }
    if (blk.k === 'table') {
      var rows = blk.rows.map(function (row, i) {
        return { row: row, i: i, score: tfScore(row.tf, q) };
      });
      var maxR = 0;
      rows.forEach(function (x) { if (x.score > maxR) maxR = x.score; });
      if (maxR <= 0) return '';
      var picksR = rows.filter(function (x) { return x.score >= maxR * 0.35; })
        .sort(function (a, b2) { return b2.score - a.score; })
        .slice(0, 3);
      picksR.sort(function (a, b2) { return a.i - b2.i; });
      if (!picksR.length) return '';
      return '<table><tbody>' + picksR.map(function (x) {
        return '<tr>' + x.row.cells.map(function (c) { return '<td>' + c.h + '</td>'; }).join('') + '</tr>';
      }).join('') + '</tbody></table>';
    }
    return '';
  }

  function buildAnswer(idx, res, lang) {
    var best = res.best;
    if (!best) return null;
    var sec = best.sec;
    var q = res.q;
    var ranked = [];
    var maxScore = 0;
    var howTo = /\bhow\b|چطور|چگونه|چه.?طور|方法|やり方|手順|使い方|には|(?:^|\s)как(?:\s|$)/.test(q.norm);
    sec.blocks.forEach(function (blk) {
      var content = tfScore(blk.tf, q);
      var heading = blk.headingTf ? tfScore(blk.headingTf, q) : 0;
      var total = content + heading * 0.35;
      if (howTo && (blk.k === 'ol' || blk.k === 'ul')) total *= 1.3;
      if (total > maxScore) maxScore = total;
      if (content > 0) ranked.push({ blk: blk, content: content, heading: heading, score: total });
    });
    if (!ranked.length || maxScore <= 0) return null;
    ranked.sort(function (a, b) { return b.score - a.score; });
    var picked = [];
    for (var i = 0; i < ranked.length && picked.length < 3; i++) {
      if (i > 0 && ranked[i].score < maxScore * 0.24) break;
      picked.push(ranked[i]);
    }
    if (howTo) {
      var bestList = null;
      picked.forEach(function (x) {
        if (x.blk.k !== 'ol') return;
        if (!bestList || x.blk.order < bestList.blk.order) bestList = x;
      });
      if (!bestList) {
        ranked.forEach(function (x) {
          if (x.blk.k !== 'ol') return;
          if (x.score < maxScore * 0.35) return;
          if (!bestList || x.blk.order < bestList.blk.order) bestList = x;
        });
      }
      if (bestList && picked.indexOf(bestList) < 0) {
        picked = [bestList].concat(picked).slice(0, 3);
      } else if (bestList && picked[0] !== bestList) {
        picked = [bestList].concat(picked.filter(function (x) { return x !== bestList; }));
      }
    }
    if (picked.length > 1) {
      var lead = picked[0];
      var rest = picked.slice(1).sort(function (a, b) { return a.blk.order - b.blk.order; });
      picked = [lead].concat(rest);
    }

    var html = '';
    var lastHeading = '';
    var charCount = 0;
    for (var j = 0; j < picked.length; j++) {
      var b = picked[j];
      var rendered = renderBlock(b, q, idx);
      if (!rendered) continue;
      if (j > 0 && charCount > 900) break;
      var headingOut = '';
      if (b.blk.heading && b.blk.heading !== lastHeading && (b.heading > 0 || b.content > 0)) {
        headingOut = '<p class="pulse-chat-sub"><strong>' + escapeHtml(b.blk.heading) + '</strong></p>';
        lastHeading = b.blk.heading;
      }
      html += headingOut + rendered;
      charCount += b.blk.text ? b.blk.text.length : 200;
    }
    if (!html) return null;
    return html;
  }

  function sourcesHtml(res, answerLang, label) {
    if (!res || !res.results || !res.results.length) return '';
    var top = res.results[0];
    var links = [];
    for (var i = 0; i < res.results.length && links.length < 3; i++) {
      var r = res.results[i];
      if (i > 0 && r.score < top.score * 0.55) break;
      links.push('<a href="' + docsHref(answerLang, r.sec.id) + '">' + escapeHtml(r.sec.title) + '</a>');
    }
    if (!links.length) return '';
    return '<div class="pulse-chat-sources"><span>' + escapeHtml(label) + '</span>' + links.join('') + '</div>';
  }

  function fallbackHtml(res, lang) {
    var u = UI[lang] || UI.en;
    var links = sourcesHtml(res, lang, u.closest);
    if (!links) {
      links = '<p><a href="' + docsPageHref(lang) + '">' + escapeHtml(u.openDocs) + '</a></p>';
    }
    return '<p>' + escapeHtml(u.noMatch) + '</p>' + links;
  }

  function errorHtml(lang) {
    var u = UI[lang] || UI.en;
    return '<p>' + escapeHtml(u.error) + '</p><p><a href="' + docsPageHref(lang) + '">' + escapeHtml(u.openDocs) + '</a></p>';
  }

  function lookupLang(lang, query, cb) {
    ensureData(lang, function (err) {
      if (err) { cb(err); return; }
      try {
        var idx = indexCache[lang];
        var res = searchIndex(idx, query, lang);
        if (res.best && res.confident) {
          var ans = buildAnswer(idx, res, lang);
          if (ans) {
            var u = UI[lang] || UI.en;
            cb(null, {
              lang: lang,
              matched: true,
              html: ans + sourcesHtml(res, lang, u.sources)
            });
            return;
          }
        }
        cb(null, { lang: lang, matched: false, res: res });
      } catch (e) {
        cb(e);
      }
    });
  }

  function answerQuery(query, cb) {
    var qLang = detectLang(query);
    function finish(lang, err, out) {
      if (err || !out) {
        cb(null, { lang: lang, matched: false, html: errorHtml(lang) });
        return;
      }
      if (out.matched) {
        cb(null, out);
        return;
      }
      cb(null, { lang: lang, matched: false, html: fallbackHtml(out.res, lang) });
    }
    lookupLang(qLang, query, function (err1, out1) {
      if (!err1 && out1 && out1.matched) { finish(qLang, null, out1); return; }
      if (qLang === PAGE_LANG) { finish(PAGE_LANG, err1, out1); return; }
      lookupLang(PAGE_LANG, query, function (err2, out2) {
        if (!err2 && out2 && out2.matched) { finish(PAGE_LANG, null, out2); return; }
        if (!err1 && out1) { finish(qLang, null, out1); return; }
        if (!err2 && out2) { finish(PAGE_LANG, null, out2); return; }
        finish(PAGE_LANG, err2 || err1, null);
      });
    });
  }

  function detectLang(text) {
    if (/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/.test(text)) return 'ja';
    if (/[\u0600-\u06ff]/.test(text)) return 'fa';
    if (/[\u0400-\u04ff]/.test(text)) return 'ru';
    return 'en';
  }

  function intentOf(text) {
    var n = normalize(text).replace(/[.!?؟…]+$/g, '').trim();
    if (/^(hi|hello|hey|hi there|hello there|سلام|درود|سلام خوبی|こんにちは|こんばんは|はじめまして|привет|здравствуйте|добрый день)$/.test(n)) {
      return 'greeting';
    }
    if (/^(thanks|thank you|thanks a lot|thx|ممنون|مرسی|سپاس|ممنونم|تشکر|ありがとう|ありがとうございます|спасибо|благодарю)$/.test(n)) {
      return 'thanks';
    }
    if (/^(help|what can you do|what do you do|how does this work|who are you|what are you|راهنما|چه کاری|چیکار|کمک|چه.?کار.*می.?کنی|تو کی هستی|ヘルプ|何ができる|使い方|誰|помощь|что ты умеешь|как пользоваться|кто ты)$/.test(n)) {
      return 'help';
    }
    return '';
  }

  /* ---------- Interface ---------- */

  var root = null;
  var panel = null;
  var logEl = null;
  var inputEl = null;
  var sendBtn = null;
  var toggleBtn = null;
  var suggestionsEl = null;
  var busy = false;
  var greeted = false;
  var welcomeDone = false;

  function icons() {
    return {
      chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H6l-3 2 1-5a8 8 0 1 1 17-5z"/><path d="M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01"/></svg>',
      close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
      send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12l16-8-6 16-3-6-7-2z"/><path d="M11 14l9-10"/></svg>'
    };
  }

  function typingHtml() {
    var u = UI[PAGE_LANG] || UI.en;
    return '<span class="pulse-chat-typing" role="status" aria-label="' + escapeHtml(u.thinking) + '"><i></i><i></i><i></i></span>';
  }

  function scrollLog() {
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
  }

  function scrollToMessage(el) {
    if (!logEl || !el) return;
    var top = el.getBoundingClientRect().top - logEl.getBoundingClientRect().top + logEl.scrollTop - 8;
    logEl.scrollTop = Math.max(0, top);
  }

  function startConversation() {
    if (welcomeDone) return;
    welcomeDone = true;
    if (logEl) {
      var welcome = logEl.querySelector('.pulse-chat-welcome');
      if (welcome) logEl.removeChild(welcome);
    }
    if (suggestionsEl) {
      suggestionsEl.classList.add('is-hidden');
      suggestionsEl.setAttribute('aria-hidden', 'true');
    }
  }

  function addUserMessage(text) {
    var el = document.createElement('div');
    el.className = 'pulse-chat-msg user';
    el.textContent = text;
    logEl.appendChild(el);
    scrollLog();
  }

  function addBotMessage(html) {
    var el = document.createElement('div');
    el.className = 'pulse-chat-msg bot';
    el.innerHTML = html;
    logEl.appendChild(el);
    scrollLog();
    return el;
  }

  function setBusy(v) {
    busy = !!v;
    if (sendBtn) sendBtn.disabled = busy;
    if (logEl) logEl.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  function openChat() {
    if (!root) return;
    root.classList.add('open');
    panel.setAttribute('aria-hidden', 'false');
    toggleBtn.setAttribute('aria-expanded', 'true');
    if (!greeted) {
      greeted = true;
      var u = UI[PAGE_LANG] || UI.en;
      var welcome = addBotMessage('<p>' + escapeHtml(u.greeting) + '</p>');
      welcome.classList.add('pulse-chat-welcome');
    }
    ensureData(PAGE_LANG, function () {});
    window.setTimeout(function () {
      if (inputEl && root.classList.contains('open')) inputEl.focus();
    }, 40);
  }

  function closeChat(returnFocus) {
    if (!root) return;
    root.classList.remove('open');
    panel.setAttribute('aria-hidden', 'true');
    toggleBtn.setAttribute('aria-expanded', 'false');
    if (returnFocus && toggleBtn) toggleBtn.focus();
  }

  function submitQuestion(text) {
    if (busy) return;
    var q = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!q) {
      var eu = UI[PAGE_LANG] || UI.en;
      addBotMessage('<p>' + escapeHtml(eu.empty) + '</p>');
      if (inputEl) inputEl.focus();
      return;
    }
    startConversation();
    inputEl.value = '';
    addUserMessage(q);

    var intent = intentOf(q);
    if (intent) {
      var qLang = detectLang(q);
      var u = UI[qLang] || UI[PAGE_LANG] || UI.en;
      var msg = intent === 'greeting' ? u.greeting : (intent === 'thanks' ? u.thanks : u.help);
      addBotMessage('<p>' + escapeHtml(msg) + '</p>');
      inputEl.focus();
      return;
    }

    setBusy(true);
    var typing = addBotMessage(typingHtml());
    var started = Date.now();
    answerQuery(q, function (err, result) {
      var html = result && result.html ? result.html : errorHtml(PAGE_LANG);
      var delay = Math.max(0, 300 - (Date.now() - started));
      window.setTimeout(function () {
        typing.innerHTML = html;
        setBusy(false);
        scrollToMessage(typing);
        if (root && root.classList.contains('open') && inputEl) inputEl.focus();
      }, delay);
    });
  }

  function initChat() {
    var u = UI[PAGE_LANG] || UI.en;
    var ic = icons();
    root = document.createElement('div');
    root.className = 'pulse-chat';
    root.id = 'pulse-chat';

    panel = document.createElement('div');
    panel.className = 'pulse-chat-panel';
    panel.id = 'pulse-chat-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'false');
    panel.setAttribute('aria-label', u.title);
    panel.setAttribute('aria-hidden', 'true');

    var head = document.createElement('div');
    head.className = 'pulse-chat-head';
    head.innerHTML =
      '<span class="pulse-chat-head-icon">' + ic.chat + '</span>' +
      '<div class="pulse-chat-head-copy"><strong>' + escapeHtml(u.title) + '</strong><span>' + escapeHtml(u.subtitle) + '</span></div>' +
      '<button type="button" class="pulse-chat-close" aria-label="' + escapeHtml(u.close) + '">' + ic.close + '</button>';
    panel.appendChild(head);

    logEl = document.createElement('div');
    logEl.className = 'pulse-chat-log';
    logEl.setAttribute('role', 'log');
    logEl.setAttribute('aria-live', 'polite');
    logEl.setAttribute('aria-relevant', 'additions');
    logEl.setAttribute('aria-busy', 'false');
    panel.appendChild(logEl);

    suggestionsEl = document.createElement('div');
    suggestionsEl.className = 'pulse-chat-suggestions';
    u.suggestions.forEach(function (s) {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'pulse-chat-chip';
      chip.textContent = s;
      chip.addEventListener('click', function () {
        if (busy) return;
        submitQuestion(s);
      });
      suggestionsEl.appendChild(chip);
    });
    panel.appendChild(suggestionsEl);

    var form = document.createElement('form');
    form.className = 'pulse-chat-form';
    form.setAttribute('autocomplete', 'off');
    form.setAttribute('novalidate', 'novalidate');
    inputEl = document.createElement('input');
    inputEl.className = 'pulse-chat-input';
    inputEl.type = 'text';
    inputEl.maxLength = 400;
    inputEl.placeholder = u.placeholder;
    inputEl.setAttribute('aria-label', u.placeholder);
    sendBtn = document.createElement('button');
    sendBtn.type = 'submit';
    sendBtn.className = 'pulse-chat-send';
    sendBtn.setAttribute('aria-label', u.send);
    sendBtn.innerHTML = ic.send;
    form.appendChild(inputEl);
    form.appendChild(sendBtn);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      submitQuestion(inputEl.value);
    });
    panel.appendChild(form);

    var note = document.createElement('div');
    note.className = 'pulse-chat-note';
    note.innerHTML = noteHtml(PAGE_LANG);
    panel.appendChild(note);

    toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'pulse-chat-toggle';
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.setAttribute('aria-controls', 'pulse-chat-panel');
    toggleBtn.innerHTML = ic.chat + '<span class="pulse-chat-toggle-label">' + escapeHtml(u.toggle) + '</span>';
    toggleBtn.addEventListener('click', function () {
      if (root.classList.contains('open')) closeChat(false);
      else openChat();
    });

    var closeBtn = head.querySelector('.pulse-chat-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () { closeChat(true); });
    }
    logEl.addEventListener('click', function (e) {
      var target = e.target;
      while (target && target !== logEl) {
        if (target.tagName && target.tagName.toLowerCase() === 'a') {
          closeChat(false);
          return;
        }
        target = target.parentNode;
      }
    });

    root.appendChild(panel);
    root.appendChild(toggleBtn);
    document.body.appendChild(root);

    document.addEventListener('keydown', function (e) {
      if ((e.key === 'Escape' || e.key === 'Esc') && root.classList.contains('open')) {
        closeChat(true);
      }
    });
    document.addEventListener('click', function (e) {
      if (!root.classList.contains('open')) return;
      if (root.contains(e.target)) return;
      closeChat(false);
    });

    window.PulseChat = {
      open: openChat,
      close: function () { closeChat(false); },
      ask: function (q) {
        if (!root.classList.contains('open')) openChat();
        submitQuestion(q);
      },
      _search: function (query, lang) {
        lang = lang || PAGE_LANG;
        if (!indexCache[lang]) return null;
        var idx = indexCache[lang];
        var res = searchIndex(idx, query, lang);
        var ans = res.best && res.confident ? buildAnswer(idx, res, lang) : null;
        return {
          confident: res.confident,
          bestScore: res.best ? Math.round(res.best.score * 100) / 100 : 0,
          idfSum: Math.round(res.idfSum * 100) / 100,
          results: res.results.slice(0, 5).map(function (r) {
            return {
              id: r.sec.id, title: r.sec.title,
              score: Math.round(r.score * 100) / 100,
              coverage: Math.round(r.coverage * 100) / 100,
              hinted: r.hinted
            };
          }),
          answer: ans
        };
      },
      _load: function (lang, cb) {
        ensureData(lang || PAGE_LANG, function (err) { if (cb) cb(err || null); });
      }
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initChat);
  } else {
    initChat();
  }
})();
