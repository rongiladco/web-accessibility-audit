#!/usr/bin/env node
// Automated accessibility audit for one URL: headless Chromium (Playwright) + axe-core.
//
// Usage:
//   node run_axe_audit.mjs <url> <comma-separated-axe-tags> [outfile]
//
// Tags come from references/wcag-tags.md — pass whatever tag set matches the
// WCAG version/level the user asked for. If outfile is omitted, JSON goes to stdout.
//
// Output shape (one object):
// {
//   "url": "...", "method": "automated", "tags_used": [...],
//   "findings": [
//     { "rule_id", "impact", "wcag_criterion", "wcag_level", "wcag_url",
//       "wcag_criteria": [{number, title, level, url}, ...],
//       "description", "help", "help_url", "target", "html_snippet" }
//   ],
//   "error": null | "why automated mode failed for this URL",
//   "content_warning": absent | "the rendered page looked suspiciously sparse — see below"
// }

import { chromium } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import { writeFileSync, readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

// Single source of truth for SC titles/levels/Understanding-doc links, shared with
// heuristic_audit.py — see references/wcag-sc.json for provenance/verification notes.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WCAG_SC = JSON.parse(
  readFileSync(path.join(__dirname, '..', 'references', 'wcag-sc.json'), 'utf-8')
);

function tagsToCriteria(tags) {
  // axe-core wcag tags are "wcag" + principle digit + guideline digit + SC number (1-2 digits).
  const out = [];
  for (const t of tags) {
    const m = /^wcag(\d)(\d)(\d{1,2})$/.exec(t);
    if (!m) continue;
    const key = `${m[1]}.${m[2]}.${parseInt(m[3], 10)}`;
    const meta = WCAG_SC[key];
    if (meta) out.push({ number: key, title: meta.title, level: meta.level, url: meta.url });
  }
  return out;
}

function normalizeViolation(v) {
  const criteria = tagsToCriteria(v.tags || []);
  // A rule can map to more than one SC; report the first as primary, keep the rest visible.
  const primary = criteria[0] || { number: v.id, title: '', level: '?', url: null };
  return v.nodes.map((node) => ({
    rule_id: v.id,
    impact: v.impact || 'moderate',
    wcag_criterion: `${primary.number} ${primary.title}`.trim(),
    wcag_level: primary.level,
    wcag_url: primary.url,
    wcag_criteria: criteria,
    description: v.description,
    help: v.help,
    help_url: v.helpUrl,
    target: (node.target || []).join(' '),
    html_snippet: node.html,
    failure_summary: node.failureSummary || null,
  }));
}

async function main() {
  const [, , url, tagsArg, outfile] = process.argv;
  if (!url) {
    console.error('Usage: node run_axe_audit.mjs <url> <comma-separated-axe-tags> [outfile]');
    process.exit(1);
  }
  const tags = (tagsArg || 'wcag2a,wcag2aa,wcag21a,wcag21aa')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let browser;
  let result = { url, method: 'automated', tags_used: tags, findings: [], error: null };

  try {
    browser = await chromium.launch();
    // @axe-core/playwright requires a page created from an explicit context — a page from
    // browser.newPage() directly fails with "Please use browser.newContext()" (confirmed
    // against @axe-core/playwright ^4.10.0's own README example, not a guess).
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    } catch {
      // Pages with polling/analytics/websockets may never go idle — fall back to a looser wait
      // rather than failing the whole audit over it.
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    }

    // Trigger scroll-based lazy loading before scanning — confirmed as a real, non-theoretical
    // false-positive source (2026-08-19, madebyomnis.com/he): a WP Rocket lazy-loaded
    // background-image + background-color only attaches once its element scrolls into view
    // (IntersectionObserver-based). Scanning immediately after `goto`, with no scroll at all,
    // means axe evaluates the *pre-lazy-load* DOM — a transparent element it walks straight
    // past — and reports contrast against whatever background happens to sit further up the
    // ancestor chain, which can be a completely different color than what a real visitor who
    // scrolls the page actually sees. Scrolling through the full page first (any lazy-loading
    // library's trigger condition, not just WP Rocket's) makes the scan match reality.
    await page.evaluate(async () => {
      const step = window.innerHeight;
      const delay = (ms) => new Promise((r) => setTimeout(r, ms));
      let y = 0;
      const max = document.documentElement.scrollHeight;
      while (y < max) {
        window.scrollTo(0, y);
        await delay(120); // give an IntersectionObserver callback a moment to fire and load
        y += step;
      }
      window.scrollTo(0, 0); // back to top — scan should reflect the page as normally entered
      await delay(200);
    });

    // Sparse-content guard, added after a real failure (2026-08-19, haegoziya.com): the
    // rendered page can silently be an interstitial/gate ("click to continue", a bot check,
    // a slow client-side redirect networkidle doesn't wait long enough for) rather than the
    // real page — and a near-empty page naturally produces zero or near-zero axe findings,
    // which looks identical to "this page is clean" unless flagged explicitly. A real fetch
    // of this exact URL returned a full e-commerce page (1000KB+, hundreds of links) while
    // Playwright rendered a single-link stub — confirmed by direct comparison, not assumed.
    const elementCount = await page.evaluate(() => document.querySelectorAll('*').length);
    if (elementCount < 50) {
      result.content_warning =
        `Rendered page has only ${elementCount} DOM elements — unusually sparse for a real ` +
        'page. This may be an interstitial, a bot-detection gate, or a slow client-side ' +
        'redirect that didn\'t resolve in time, not the actual page content. Findings below ' +
        '(if any) may reflect this stub, not the real page — treat a low or zero finding ' +
        'count here with real suspicion rather than as a clean result, and cross-check ' +
        'against heuristic mode (which fetches raw HTML directly and isn\'t affected by ' +
        'this kind of client-side gate) before reporting this page as accessible.';
    }

    const axeResults = await new AxeBuilder({ page }).withTags(tags).analyze();
    result.findings = axeResults.violations.flatMap(normalizeViolation);
  } catch (err) {
    result.error = String(err && err.message ? err.message : err);
  } finally {
    if (browser) await browser.close();
  }

  const output = JSON.stringify(result, null, 2);
  if (outfile) {
    writeFileSync(outfile, output);
  } else {
    console.log(output);
  }
  // Exit 0 even on a per-page audit error — the caller distinguishes success from
  // failure via result.error, so one bad URL in a batch doesn't look like a script crash.
}

main();
