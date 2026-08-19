#!/usr/bin/env node
// Screenshots the specific element behind one or more findings, so a report can show
// the actual problem instead of just describing it. Only usable when automated mode is
// available (needs a real rendered browser) — skip this step entirely in heuristic-only runs.
//
// Usage:
//   node capture_screenshots.mjs <url> <targets.json> <output_dir>
//
// targets.json: [{ "id": "finding-01", "selector": "<css selector>" }, ...]
//   - "id" becomes the output filename (<id>.png) — use short, filesystem-safe, unique ids,
//     one per finding *block* in the report (not one per raw duplicate instance — see SKILL.md §5).
//   - "selector" is a finding's `target` field from the automated/heuristic JSON.
//
// Output (stdout or a file, same convention as the other scripts): a JSON array —
//   { "id", "status": "ok" | "hidden" | "not_found" | "error", "file": "<id>.png" | null, "reason": string | null }
// "hidden" means the element exists but isn't visible right now — that itself is useful
// signal (pairs with the "verify manually" framing for heuristic-only findings), not a bug
// to work around.

import { chromium } from 'playwright';
import { writeFileSync, mkdirSync, readFileSync } from 'fs';

// An *inset* box-shadow draws strictly inside the element's own border box — unlike
// outline (even at offset 0, some browsers still render a hair outside), an inset
// shadow can never end up clipped off by a clip region that exactly matches that box.
// That's the whole reason to use box-shadow here over outline.
const HIGHLIGHT_STYLE = 'inset 0 0 0 3px #ff2d55, inset 0 0 0 5px rgba(255,255,255,0.9)';

// Fixed-pixel padding around the element's own box, not "climb to the nearest ancestor
// of some minimum size" — ancestor size in real markup is unpredictable (a two-word
// <span> can sit directly inside a full testimonial card), so climbing produced wildly
// inconsistent crops, from "too tight to read" to "the whole card." A fixed pad gives a
// small, predictable amount of surrounding context regardless of the page's structure.
const CONTEXT_PADDING = 28;

async function main() {
  const [, , url, targetsPath, outDir, outfile] = process.argv;
  if (!url || !targetsPath || !outDir) {
    console.error('Usage: node capture_screenshots.mjs <url> <targets.json> <output_dir> [outfile]');
    process.exit(1);
  }
  const targets = JSON.parse(readFileSync(targetsPath, 'utf-8'));
  mkdirSync(outDir, { recursive: true });

  const results = [];
  let browser;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    } catch {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    }

    for (const { id, selector } of targets) {
      try {
        const locator = page.locator(selector).first();
        const count = await locator.count();
        if (count === 0) {
          results.push({ id, status: 'not_found', file: null, reason: `Selector matched no element: ${selector}` });
          continue;
        }
        const visible = await locator.isVisible();
        if (!visible) {
          results.push({ id, status: 'hidden', file: null, reason: 'Element exists but is not visible in the current rendered state.' });
          continue;
        }

        await locator.scrollIntoViewIfNeeded();
        const targetHandle = await locator.elementHandle();
        const prevShadow = await targetHandle.evaluate((el, style) => {
          const prev = el.style.boxShadow;
          el.style.boxShadow = style;
          return prev;
        }, HIGHLIGHT_STYLE);

        // boundingBox() is relative to the main frame and already accounts for the
        // scroll position from scrollIntoViewIfNeeded() above — verified empirically
        // (captured region matched the highlighted element exactly), not assumed.
        const box = await targetHandle.boundingBox();
        const filePath = `${outDir}/${id}.png`;
        if (box) {
          const viewport = page.viewportSize();
          const clip = {
            x: Math.max(0, box.x - CONTEXT_PADDING),
            y: Math.max(0, box.y - CONTEXT_PADDING),
            width: Math.min(box.width + CONTEXT_PADDING * 2, viewport.width),
            height: Math.min(box.height + CONTEXT_PADDING * 2, viewport.height),
          };
          await page.screenshot({ path: filePath, clip });
        } else {
          // Rare: element reported visible but has no box by the time we got here
          // (animation, layout shift). Fall back to a direct element screenshot.
          await targetHandle.screenshot({ path: filePath });
        }

        await targetHandle.evaluate((el, prev) => { el.style.boxShadow = prev; }, prevShadow);
        results.push({ id, status: 'ok', file: `${id}.png`, reason: null });
      } catch (err) {
        results.push({ id, status: 'error', file: null, reason: String(err && err.message ? err.message : err) });
      }
    }
  } finally {
    if (browser) await browser.close();
  }

  const output = JSON.stringify(results, null, 2);
  if (outfile) {
    writeFileSync(outfile, output);
  } else {
    console.log(output);
  }
}

main();
