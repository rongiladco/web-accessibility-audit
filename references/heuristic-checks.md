# Heuristic mode — rule reference

`scripts/heuristic_audit.py` runs these checks against raw fetched HTML (no rendering, no computed styles). Every finding it emits already carries the `wcag_criterion`/`wcag_level`/`impact` shown here — this file is for sanity-checking a finding, not something you need to consult on every run.

Because nothing here can see computed styles, **all of these checks stay near WCAG Level A** — they're structural/parseable properties of the markup itself. If the requested standard is AA or AAA, say clearly in the report that heuristic mode only reliably covers a subset of Level A and that real AA/AAA confidence (contrast, reflow, focus visibility, text spacing) requires automated mode.

| Rule ID | Checks for | WCAG criterion | Level | Default severity |
|---|---|---|---|---|
| `img-alt` | `<img>` with no `alt` attribute at all (not even `alt=""`) | 1.1.1 Non-text Content | A | critical |
| `input-label` | `<input>`/`<select>`/`<textarea>` with no associated `<label>`, `aria-label`, `aria-labelledby`, or `title` | 1.3.1 Info and Relationships / 4.1.2 Name, Role, Value | A | critical |
| `document-title` | Missing or empty `<title>` | 2.4.2 Page Titled | A | serious |
| `html-lang` | `<html>` missing a `lang` attribute | 3.1.1 Language of Page | A | serious |
| `link-name` | `<a href>` or `<button>` with no text content, `aria-label`, `aria-labelledby`, or `title` (e.g. icon-only with nothing else) | 2.4.4 Link Purpose (In Context) / 4.1.2 Name, Role, Value | A | serious |
| `table-headers` | `<table>` containing `<tr><td>` data rows but zero `<th>` elements | 1.3.1 Info and Relationships | A | serious |
| `media-captions` | `<video>` (not `muted`) or `<audio>` with no child `<track kind="captions">` — a `muted` video is skipped, since 1.2.2 applies to prerecorded *audio* content and a muted element (typical for autoplay/loop decorative background clips) has none to caption | 1.2.2 Captions (Prerecorded) | A | critical |
| `heading-order` | A heading level skips one or more levels going deeper (e.g. an `<h2>` followed directly by an `<h4>`, with no `<h3>` between) | 1.3.1 Info and Relationships | A | moderate |
| `heading-missing-h1` | Page has headings but no `<h1>` anywhere | 2.4.6 Headings and Labels (informative use here) | A | minor |
| `vague-link-text` | Link/button text is one of a fixed vague-phrase list ("click here", "read more", "learn more", "here", "more", "link") with no surrounding context that would make its target clear out of context | 2.4.4 Link Purpose (In Context) | A | moderate |
| `duplicate-id` | Same `id` attribute value appears on more than one element | 4.1.1 Parsing | A | moderate — **note:** WCAG 2.2 formally removed 4.1.1 as obsolete (modern browsers/AT handle malformed HTML consistently). If the requested standard is 2.2, still report this as a real HTML-hygiene issue (duplicate IDs break `aria-labelledby`/`for` associations and can confuse AT in practice) but cite it as a best practice, not a WCAG 2.2 violation. |
| `positive-tabindex` | Any `tabindex` value greater than `0` | 2.4.3 Focus Order | A | moderate |
| `skip-link` | No link near the top of `<body>` pointing to a `#`-anchor before the first `<nav>`/`<header>` (a "skip to content" pattern) | 2.4.1 Bypass Blocks | A | minor |
| `landmark-missing` | No `<main>` element and no `role="main"` anywhere in the page | 1.3.1 Info and Relationships | A | minor |

## A real limitation of `target` selectors: no sibling-index tracking

`target` for an element without an `id` is built from tag + class + one distinguishing attribute (see `_build_selector` in the script) — this narrows the match a lot, but when several elements share identical tag/class/attributes (e.g. multiple `<a class="nav-link" href="#">` submenu toggles that are otherwise indistinguishable from static attributes alone), the selector still matches all of them, and `.first()` in `capture_screenshots.mjs` will grab whichever happens to come first in the document — not necessarily the specific one that was actually flagged. This was caught directly during a real run (2026-08-19, madebyomnis.com/he): a "hidden toggle" finding's selector also matched two *visible*, correctly-labeled nav items with the same `href="#"`, and the auto-captured screenshot silently showed the wrong element.

axe-core doesn't have this problem — it computes a full nth-child CSS path by walking the real DOM tree. Reproducing that in `heuristic_audit.py` would mean tracking each element's position among its siblings (a real tree, not the ad hoc per-feature stacks this parser currently keeps), which is a bigger change than a one-line fix. Until that's built: if a screenshot for a heuristic-only finding comes back `"ok"` but the description doesn't obviously match what's in the image, don't trust it blindly — spot-check with a quick direct query (Playwright `locator.nth()` against the known duplicate count, or similar) before including it in a report, the same way this exact case was caught rather than shipped.

## Why these and not others

This list is deliberately the set of things that are *reliably* determinable from static HTML alone. Things like color contrast, focus-visible styling, reflow at 400% zoom, and text spacing all depend on computed/rendered styles and are explicitly **not** attempted here — a false "pass" on those would be worse than admitting the audit didn't check them. If a run needs those covered without automated mode being available, that's a real gap worth surfacing to whoever asked for the audit rather than quietly approximating (e.g. parsing inline `style` attributes for contrast is unreliable enough — external stylesheets, cascade, `!important`, media queries — that it isn't worth the false confidence it would create).
