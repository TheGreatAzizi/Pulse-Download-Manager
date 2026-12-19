#!/usr/bin/env python3
"""Build the offline documentation index used by the site chatbot.

Usage: python scripts/build-chat-data.py
"""
import html
import io
import json
import os
import re
import sys
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "docs", "assets")

PAGES = {
    "en": os.path.join(ROOT, "docs", "docs", "index.html"),
    "fa": os.path.join(ROOT, "docs", "fa", "docs", "index.html"),
    "ja": os.path.join(ROOT, "docs", "ja", "docs", "index.html"),
    "ru": os.path.join(ROOT, "docs", "ru", "docs", "index.html"),
}

ALLOWED = {"strong", "code", "kbd", "em", "b", "i", "br"}


class InlineCleaner(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out = []
        self.stack = []

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in ("br",):
            self.out.append(" ")
            return
        if tag in ALLOWED:
            if tag in ("b",):
                tag = "strong"
            if tag in ("i",):
                tag = "em"
            self.stack.append(tag)
            self.out.append("<%s>" % tag)
        # all other tags are dropped, inline text is kept

    def handle_startendtag(self, tag, attrs):
        if tag.lower() == "br":
            self.out.append(" ")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in ("b",):
            tag = "strong"
        elif tag in ("i",):
            tag = "em"
        if tag in ALLOWED and tag != "br" and tag in self.stack:
            while self.stack:
                top = self.stack.pop()
                self.out.append("</%s>" % top)
                if top == tag:
                    break

    def handle_data(self, data):
        self.out.append(html.escape(data, quote=False))

    def handle_comment(self, data):
        pass


def clean_inline(raw):
    raw = re.sub(r"<(script|style)\b[^>]*>.*?</\1>", "", raw, flags=re.S | re.I)
    p = InlineCleaner()
    p.feed(raw)
    p.close()
    text = "".join(p.out)
    text = text.replace("\u00a0", " ").replace("\u200b", "")
    text = re.sub(r"[ \t\r\n]+", " ", text)
    text = re.sub(r"\s+([,.!?;:])", r"\1", text)
    text = re.sub(r"(<br>\s*)+", " ", text)
    return text.strip()


def plain(raw):
    p = InlineCleaner()
    p.feed(raw)
    p.close()
    t = "".join(p.out)
    t = re.sub(r"<[^>]+>", "", t)
    return html.unescape(t).strip()


def parse_blocks(body):
    blocks = []
    pat = re.compile(
        r"<(h3|p|ul|ol|div|pre|table)\b([^>]*)>(.*?)</\1>", re.S | re.I
    )
    for m in pat.finditer(body):
        tag = m.group(1).lower()
        attrs = m.group(2)
        inner = m.group(3)
        if tag == "div":
            if 'class="doc-note"' not in attrs:
                continue
            blocks.append({"k": "note", "h": clean_inline(inner)})
        elif tag == "h3":
            blocks.append({"k": "h3", "h": clean_inline(inner)})
        elif tag == "p":
            h = clean_inline(inner)
            if h:
                blocks.append({"k": "p", "h": h})
        elif tag in ("ul", "ol"):
            items = []
            for li in re.findall(r"<li\b[^>]*>(.*?)</li>", inner, re.S | re.I):
                t = clean_inline(li)
                if t:
                    items.append(t)
            if items:
                blocks.append({"k": tag, "h": items})
        elif tag == "pre":
            h = clean_inline(inner)
            if h:
                blocks.append({"k": "pre", "h": h})
        elif tag == "table":
            rows = []
            for tr in re.findall(r"<tr\b[^>]*>(.*?)</tr>", inner, re.S | re.I):
                ths = re.findall(r"<th\b[^>]*>(.*?)</th>", tr, re.S | re.I)
                if ths and not re.search(r"<td\b", tr, re.I):
                    continue
                cells = [
                    clean_inline(c)
                    for c in re.findall(r"<t[dh]\b[^>]*>(.*?)</t[dh]>", tr, re.S | re.I)
                ]
                if len(cells) >= 2:
                    rows.append(cells)
            if rows:
                blocks.append({"k": "table", "h": rows})
    return blocks


def parse_page(path):
    t = io.open(path, encoding="utf-8").read()
    sections = []
    pat = re.compile(
        r'<section class="doc-section[^"]*" id="([^"]+)"><h2>(.*?)</h2>(.*?)</section>',
        re.S,
    )
    for m in pat.finditer(t):
        sid = m.group(1)
        title = plain(m.group(2))
        blocks = parse_blocks(m.group(3))
        sections.append({"id": sid, "title": title, "blocks": blocks})
    return sections


def main():
    os.makedirs(ASSETS, exist_ok=True)
    total = 0
    for lang, path in PAGES.items():
        sections = parse_page(path)
        payload = {"lang": lang, "sections": sections}
        js = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        js = js.replace("</", "<\\/")
        out = "window.PULSE_CHAT_DATA=window.PULSE_CHAT_DATA||{};window.PULSE_CHAT_DATA[%s]=%s;\n" % (
            json.dumps(lang),
            js,
        )
        dest = os.path.join(ASSETS, "chat-data-%s.js" % lang)
        io.open(dest, "w", encoding="utf-8", newline="\n").write(out)
        total += len(out.encode("utf-8"))
        print(lang, "sections", len(sections), "bytes", len(out.encode("utf-8")), "->", dest)
    print("total bytes", total)


if __name__ == "__main__":
    main()
