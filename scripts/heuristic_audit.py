#!/usr/bin/env python3
"""Fallback accessibility audit: static HTML analysis, stdlib only (no pip install needed).

Use only when automated mode (run_axe_audit.mjs) isn't available. This cannot see
computed styles, so it never reports on color contrast, focus-visible styling,
reflow, or text spacing — see references/heuristic-checks.md for exactly what it
does and doesn't check, and why.

Usage:
    python3 heuristic_audit.py <url> [outfile]

Output: one JSON object -> {"url", "method": "heuristic", "findings": [...], "error",
"content_warning": absent | "raw HTML looked suspiciously sparse — see below"}
Each finding: {rule_id, impact, wcag_criterion, wcag_level, wcag_url, wcag_criteria, description,
help, target, html_snippet}
"""
import json
import re
import sys
import urllib.error
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

VAGUE_LINK_PHRASES = {"click here", "here", "more", "read more", "learn more", "link", "click"}

# Single source of truth for SC titles/levels/Understanding-doc links, shared with
# run_axe_audit.mjs — see references/wcag-sc.json for provenance/verification notes.
_WCAG_SC_PATH = Path(__file__).resolve().parent.parent / "references" / "wcag-sc.json"
WCAG_SC = json.loads(_WCAG_SC_PATH.read_text(encoding="utf-8"))


class A11yParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.findings = []
        self.tag_order = 0
        self.ids_seen = {}
        self.heading_sequence = []
        self.saw_h1 = False
        self.html_lang = None
        self.title_parts = []
        self._in_title = False
        self.first_landmark_or_nav_seen = False
        self.saw_main = False
        self.skip_link_found = False
        self._label_depth = 0
        self.label_for_ids = set()
        self._link_stack = []
        self._table_stack = []
        self._media_stack = []
        self._pending_fields = []
        self._noscript_depth = 0

    # -- helpers --------------------------------------------------------
    @staticmethod
    def _build_selector(tag, attrs):
        """A bare tag name ("a", "img") matches every element of that type on the page —
        useless for re-locating the *specific* flagged element later (e.g. for a
        screenshot), since `.first()` against it just grabs whichever one happens to be
        first in the document, not the one that was actually flagged. Not a full unique
        CSS path (that needs sibling-index tracking this streaming parser doesn't do),
        but tag+class+one distinguishing attribute narrows the match a great deal — often
        down to a small, visually-interchangeable set of identical elements, which is
        good enough for "show a representative screenshot of this pattern."
        """
        if attrs.get("id"):
            return f'#{attrs["id"]}'
        parts = [tag]
        classes = attrs.get("class", "").split()
        if classes:
            parts.append("." + ".".join(classes))
        for key in ("type", "href", "name"):
            val = attrs.get(key)
            if val:
                parts.append(f'[{key}="{val.replace(chr(34), chr(92) + chr(34))}"]')
                break  # one distinguishing attribute is usually enough; more gets brittle
        return "".join(parts)

    def _finding(self, rule_id, impact, criteria_numbers, description, help_text, tag, attrs):
        """criteria_numbers: list of WCAG SC numbers like ["1.3.1", "4.1.2"] — looked up
        against the shared WCAG_SC table for title/level/url. First entry is primary."""
        attr_str = " ".join(f'{k}="{v}"' for k, v in attrs.items() if v not in (None, ""))
        snippet = f"<{tag}{' ' + attr_str if attr_str else ''}>"
        target = self._build_selector(tag, attrs)
        criteria = []
        for num in criteria_numbers:
            meta = WCAG_SC.get(num)
            if meta:
                criteria.append({"number": num, "title": meta["title"], "level": meta["level"], "url": meta["url"]})
        primary = criteria[0] if criteria else {"number": criteria_numbers[0] if criteria_numbers else "?",
                                                  "title": "", "level": "?", "url": None}
        return {
            "rule_id": rule_id,
            "impact": impact,
            "wcag_criterion": f'{primary["number"]} {primary["title"]}'.strip(),
            "wcag_level": primary["level"],
            "wcag_url": primary["url"],
            "wcag_criteria": criteria,
            "description": description,
            "help": help_text,
            "target": target,
            "html_snippet": snippet,
        }

    # -- HTMLParser hooks -------------------------------------------------
    def handle_starttag(self, tag, attrs_list):
        tag_l = tag.lower()

        if tag_l == "noscript":
            self._noscript_depth += 1
            return
        if self._noscript_depth > 0:
            # Content inside <noscript> is inert for the vast majority of real users
            # (anyone with JS enabled never gets it attached to the DOM at all — browsers
            # parse it as opaque text, not as real elements). Checking it as if it were
            # live markup produces false positives on almost every site with a no-JS
            # analytics fallback (Facebook Pixel, GA, etc. all ship one). Skip entirely.
            return

        self.tag_order += 1
        attrs = dict(attrs_list)

        _id = attrs.get("id")
        if _id:
            self.ids_seen[_id] = self.ids_seen.get(_id, 0) + 1

        if tag_l == "html":
            self.html_lang = attrs.get("lang")

        elif tag_l == "title":
            self._in_title = True

        elif tag_l in ("nav", "header") and not self.first_landmark_or_nav_seen:
            self.first_landmark_or_nav_seen = True

        elif tag_l == "main" or (attrs.get("role", "").lower() == "main"):
            self.saw_main = True

        elif tag_l == "label":
            self._label_depth += 1
            for_id = attrs.get("for")
            if for_id:
                self.label_for_ids.add(for_id)

        elif tag_l == "img":
            if "alt" not in attrs:
                self.findings.append(self._finding(
                    "img-alt", "critical", ["1.1.1"],
                    "Image has no alt attribute at all (not even alt=\"\").",
                    'Add an alt attribute describing the image, or alt="" if it is purely decorative.',
                    tag, attrs))
            if self._link_stack and attrs.get("alt"):
                self._link_stack[-1]["has_name"] = True

        elif tag_l in ("input", "select", "textarea"):
            input_type = attrs.get("type", "").lower()
            if input_type not in ("hidden", "submit", "button", "reset", "image"):
                # title is a real (if weak/inconsistently-announced) accessible-name source
                # per the accname computation spec — axe-core accepts it too. Not checking it
                # made this rule stricter than the real spec, flagging things that do have a
                # (bad, but real) name. Caught in a real run (2026-08-19, haegoziya.com).
                has_name = bool(attrs.get("aria-label") or attrs.get("aria-labelledby") or attrs.get("title"))
                has_name = has_name or self._label_depth > 0
                self._pending_fields.append({"tag": tag_l, "attrs": dict(attrs), "has_name": has_name})

        elif tag_l == "table":
            self._table_stack.append({"has_th": False, "has_td": False, "attrs": attrs})

        elif tag_l == "th" and self._table_stack:
            self._table_stack[-1]["has_th"] = True

        elif tag_l == "td" and self._table_stack:
            self._table_stack[-1]["has_td"] = True

        elif tag_l in ("video", "audio"):
            # A muted <video> (typical for autoplay/loop decorative background clips) has no
            # audio track to caption in the first place — WCAG 1.2.2 applies to prerecorded
            # *audio* content, so flagging one for missing captions is a category error, not
            # a real finding. "muted" is present bool-attribute-style (value None) when
            # written without ="...", so check key presence, not truthiness of the value.
            self._media_stack.append({"has_captions": False, "attrs": attrs, "muted": "muted" in attrs})

        elif tag_l == "track" and self._media_stack:
            if attrs.get("kind", "").lower() == "captions":
                self._media_stack[-1]["has_captions"] = True

        elif re.match(r"^h[1-6]$", tag_l):
            level = int(tag_l[1])
            if level == 1:
                self.saw_h1 = True
            if self.heading_sequence and level - self.heading_sequence[-1] > 1:
                prev = self.heading_sequence[-1]
                self.findings.append(self._finding(
                    "heading-order", "moderate", ["1.3.1"],
                    f"Heading level jumps from h{prev} to h{level} without an intermediate level.",
                    f"Use h{prev + 1} here, or restructure so heading levels only ever increase by one.",
                    tag, attrs))
            self.heading_sequence.append(level)

        elif tag_l in ("a", "button"):
            href = attrs.get("href", "")
            if not self.first_landmark_or_nav_seen and tag_l == "a" and href.startswith("#"):
                self.skip_link_found = True
            self._link_stack.append({
                "tag": tag_l, "attrs": dict(attrs), "text": "",
                # title counts too — see the matching comment on the input/select/textarea
                # branch above for why (accname spec, not just aria-label/aria-labelledby).
                "has_name": bool(attrs.get("aria-label") or attrs.get("aria-labelledby") or attrs.get("title")),
            })

        tabindex = attrs.get("tabindex")
        if tabindex is not None:
            try:
                if int(tabindex) > 0:
                    self.findings.append(self._finding(
                        "positive-tabindex", "moderate", ["2.4.3"],
                        f'tabindex="{tabindex}" forces this element out of natural document focus order.',
                        'Use tabindex="0" (or remove tabindex) and reorder the markup instead of a positive value.',
                        tag, attrs))
            except ValueError:
                pass

    def handle_data(self, data):
        if self._noscript_depth > 0:
            return
        if self._in_title:
            self.title_parts.append(data)
        if self._link_stack:
            self._link_stack[-1]["text"] += data

    def handle_endtag(self, tag):
        tag_l = tag.lower()

        if tag_l == "noscript":
            if self._noscript_depth > 0:
                self._noscript_depth -= 1
            return
        if self._noscript_depth > 0:
            return  # matches the skip in handle_starttag — keeps stacks consistent

        if tag_l == "title":
            self._in_title = False

        elif tag_l == "label" and self._label_depth > 0:
            self._label_depth -= 1

        elif tag_l == "table" and self._table_stack:
            t = self._table_stack.pop()
            if t["has_td"] and not t["has_th"]:
                self.findings.append(self._finding(
                    "table-headers", "serious", ["1.3.1"],
                    "Table has data rows (<td>) but no <th> header cells at all.",
                    'Mark header cells with <th scope="col"> or <th scope="row">.',
                    "table", t["attrs"]))

        elif tag_l in ("video", "audio") and self._media_stack:
            m = self._media_stack.pop()
            if not m["has_captions"] and not m["muted"]:
                self.findings.append(self._finding(
                    "media-captions", "critical", ["1.2.2"],
                    f"<{tag_l}> has no <track kind=\"captions\"> child.",
                    'Add a <track kind="captions" src="..." srclang="..."> with real caption content.',
                    tag_l, m["attrs"]))

        elif tag_l in ("a", "button") and self._link_stack:
            link = self._link_stack.pop()
            text = re.sub(r"\s+", " ", link["text"]).strip()
            has_name = link["has_name"] or bool(text)
            if not has_name:
                self.findings.append(self._finding(
                    "link-name", "serious", ["2.4.4"],
                    f"<{link['tag']}> has no text content, aria-label, or aria-labelledby.",
                    "Add visible text, or an aria-label describing the destination/action.",
                    link["tag"], link["attrs"]))
            elif text.lower() in VAGUE_LINK_PHRASES:
                self.findings.append(self._finding(
                    "vague-link-text", "moderate", ["2.4.4"],
                    f'<{link["tag"]}> text is "{text}" — not distinguishable out of context '
                    "(e.g. in a screen reader's links-only list).",
                    'Use text that describes the destination on its own, e.g. "Read the pricing guide".',
                    link["tag"], link["attrs"]))

    def finalize(self):
        for f in self._pending_fields:
            attrs = f["attrs"]
            has_name = f["has_name"] or (attrs.get("id") in self.label_for_ids)
            if not has_name:
                self.findings.append(self._finding(
                    "input-label", "critical", ["1.3.1", "4.1.2"],
                    "Form field has no associated <label>, aria-label, or aria-labelledby.",
                    'Add <label for="...">, wrap the field in a <label>, or add aria-label.',
                    f["tag"], attrs))

        title_text = "".join(self.title_parts).strip()
        if not title_text:
            self.findings.append(self._finding(
                "document-title", "serious", ["2.4.2"],
                "Page has no <title>, or it is empty.",
                "Add a descriptive, unique <title> in <head>.", "title", {}))

        if not self.html_lang:
            self.findings.append(self._finding(
                "html-lang", "serious", ["3.1.1"],
                "<html> has no lang attribute.",
                'Add lang="en" (or the page\'s actual language code) to <html>.', "html", {}))

        if self.heading_sequence and not self.saw_h1:
            self.findings.append(self._finding(
                "heading-missing-h1", "minor", ["2.4.6"],
                "Page has headings but no <h1>.",
                "Add exactly one <h1> that names the page's main content.", "body", {}))

        if not self.saw_main:
            self.findings.append(self._finding(
                "landmark-missing", "minor", ["1.3.1"],
                'No <main> element and no role="main" found.',
                "Wrap the page's primary content in <main> so assistive tech can jump straight to it.",
                "body", {}))

        if self.first_landmark_or_nav_seen and not self.skip_link_found:
            self.findings.append(self._finding(
                "skip-link", "minor", ["2.4.1"],
                "No \"skip to content\" link found before the first <nav>/<header>.",
                'Add a visually-hideable <a href="#main"> as the first focusable element in <body>.',
                "body", {}))

        for id_val, count in self.ids_seen.items():
            if count > 1:
                self.findings.append(self._finding(
                    "duplicate-id", "moderate", ["4.1.1"],
                    f'id="{id_val}" appears {count} times in the document.',
                    "IDs must be unique — duplicates break aria-labelledby/for associations and anchors.",
                    "*", {"id": id_val}))


def audit(url: str) -> dict:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": (
                "Mozilla/5.0 (compatible; WebAccessibilityAuditSkill/1.0; "
                "+heuristic-mode, no JS execution)"
            )
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            charset = resp.headers.get_content_charset() or "utf-8"
            html = resp.read().decode(charset, errors="replace")
    except urllib.error.HTTPError as e:
        return {"url": url, "method": "heuristic", "findings": [], "error": f"HTTP {e.code}: {e.reason}"}
    except urllib.error.URLError as e:
        return {"url": url, "method": "heuristic", "findings": [], "error": f"Could not fetch page: {e.reason}"}
    except Exception as e:  # noqa: BLE001 - report, don't crash the batch
        return {"url": url, "method": "heuristic", "findings": [], "error": str(e)}

    parser = A11yParser()
    try:
        parser.feed(html)
        parser.finalize()
    except Exception as e:  # noqa: BLE001 - malformed HTML shouldn't kill the whole run
        return {"url": url, "method": "heuristic", "findings": parser.findings,
                 "error": f"Parsing stopped early: {e}"}

    result = {"url": url, "method": "heuristic", "findings": parser.findings, "error": None}

    # Sparse-content guard, mirroring run_axe_audit.mjs's — confirmed as the same class of
    # problem from the opposite direction (2026-08-19, excalidraw.com, a bare client-rendered
    # React shell): raw HTML for a real page ran 226-363 tags across every other site tested
    # this project; a bare SPA shell (<div id="root"></div>, everything else JS-injected) came
    # in at 51. Without this, a JS-heavy page can return a small, plausible-looking finding
    # count (2, here) that's actually near-total under-coverage, not a clean or near-clean page.
    if parser.tag_order < 80:
        result["content_warning"] = (
            f"Raw HTML has only {parser.tag_order} tags — unusually sparse for a real page. "
            "This may be a JavaScript-rendered app (React/Vue/etc.) whose real content only "
            "exists after the client runs — heuristic mode never executes JS, so it can only "
            "see whatever's in the server-delivered HTML. Findings above (if any) likely "
            "reflect an empty shell, not the real page — cross-check against automated mode "
            "(which renders the page in a real browser) before reporting this page as clean."
        )

    return result


def main():
    if len(sys.argv) < 2:
        print("Usage: python3 heuristic_audit.py <url> [outfile]", file=sys.stderr)
        sys.exit(1)
    url = sys.argv[1]
    outfile = sys.argv[2] if len(sys.argv) > 2 else None

    result = audit(url)
    output = json.dumps(result, indent=2, ensure_ascii=False)
    if outfile:
        with open(outfile, "w", encoding="utf-8") as f:
            f.write(output)
    else:
        print(output)


if __name__ == "__main__":
    main()
