#!/usr/bin/env node
// Checks for one URL that need a page being *used*, which neither axe nor raw HTML can see:
// walking it with the Tab key, a skip link that really skips, reflow at 320px, and WCAG text spacing.
//
// Usage:
//   node interaction_checks.mjs <url> [outfile]
//
// Output: { "url", "method": "interaction", "keyboard": { "stops", "completed", "not_reached": [...] },
//   "findings": [ same shape as run_axe_audit.mjs ], "error": null | "..." }
//
// Presses only Tab, plus Enter on an in-page "#" skip link. It never clicks or submits anything.

import { chromium } from 'playwright';
import { writeFileSync, readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WCAG_SC = JSON.parse(readFileSync(path.join(__dirname, '..', 'references', 'wcag-sc.json'), 'utf-8'));
const MAX_STOPS = 150;

function finding(rule_id, impact, sc, description, help, el) {
  const meta = WCAG_SC[sc];
  return {
    rule_id, impact, wcag_criterion: `${sc} ${meta.title}`, wcag_level: meta.level, wcag_url: meta.url,
    wcag_criteria: [{ number: sc, ...meta }], description, help,
    target: el ? el.target : 'html', html_snippet: el ? el.html : null,
  };
}

async function open(browser, url, viewport) {
  const page = await (await browser.newContext({ viewport })).newPage();
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
  } catch {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  }
  await page.evaluate(() => {
    const describe = (el) => {
      const parts = [];
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
        if (n.id) { parts.unshift('#' + CSS.escape(n.id)); break; }
        const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [n];
        parts.unshift(n.tagName.toLowerCase() + (same.length > 1 ? `:nth-of-type(${same.indexOf(n) + 1})` : ''));
      }
      return { target: parts.join(' > '), html: el.outerHTML.slice(0, 300) };
    };
    // Focus may be drawn on the control itself or on a wrapper (:focus-within).
    const look = (el) => [el, el.parentElement, el.parentElement && el.parentElement.parentElement].filter(Boolean).map((n) => {
      const c = getComputedStyle(n);
      const outline = c.outlineStyle === 'none' || parseFloat(c.outlineWidth) === 0 ? 'none' : `${c.outlineStyle} ${c.outlineWidth} ${c.outlineColor}`;
      return [outline, c.boxShadow, c.borderColor, c.borderWidth, c.backgroundColor, c.backgroundImage, c.color, c.textDecorationLine, c.transform, c.opacity].join('|');
    });
    window.__a11y = { describe, look, rest: new Map() };
  });
  return page;
}

async function keyboard(browser, url, result) {
  const page = await open(browser, url, { width: 1280, height: 720 });
  await page.evaluate(() => {
    const a = window.__a11y;
    a.all = [...document.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex]')].filter((el) =>
      el.tabIndex >= 0 && !el.disabled && el.type !== 'radio' && !el.closest('[inert]') &&
      el.checkVisibility({ visibilityProperty: true }));
    a.all.forEach((el) => a.rest.set(el, a.look(el)));
    a.seen = new Set();
  });

  let stops = 0, completed = false;
  for (; stops < MAX_STOPS; stops++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(260); // let focus transitions settle
    // Smooth scrolling can take a second to bring the control into view: wait until it stops moving.
    await page.evaluate(async () => {
      const top = () => (document.activeElement ? document.activeElement.getBoundingClientRect().top : 0);
      for (let i = 0, still = 0, last = top(); i < 25 && still < 2; i++) {
        await new Promise((r) => setTimeout(r, 80));
        still = Math.abs(top() - last) < 0.5 ? still + 1 : 0;
        last = top();
      }
    });
    const s = await page.evaluate(() => {
      const a = window.__a11y;
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return { end: true };
      if (a.seen.has(el)) return { end: true, repeated: true };
      a.seen.add(el);
      if (el.tagName === 'IFRAME') return {};
      const rest = a.rest.get(el);
      const now = a.look(el);
      const b = el.getBoundingClientRect();
      const points = [[.5, .5], [.1, .1], [.9, .1], [.1, .9], [.9, .9]]
        .map(([x, y]) => [b.left + b.width * x, b.top + b.height * y])
        .filter(([x, y]) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight);
      const hit = points.map(([x, y]) => document.elementFromPoint(x, y));
      const covered = points.length > 0 && hit.every((h) => h && !el.contains(h) && !h.contains(el) &&
        ![...(el.labels || [])].some((l) => l.contains(h)));
      return {
        ...a.describe(el),
        noIndicator: !!rest && rest.join() === now.join(),
        covered: covered ? a.describe(hit[0]).target : null,
        offscreen: points.length === 0,
        hash: el.tagName === 'A' && (el.getAttribute('href') || '').startsWith('#') ? el.getAttribute('href') : null,
      };
    });
    if (s.end) { completed = !s.repeated; break; }
    if (s.noIndicator) result.findings.push(finding('focus-visible', 'serious', '2.4.7',
      'No style change was detected on this control or its wrappers when it received keyboard focus.',
      'Give it a clear :focus-visible style. Compare a focused screenshot first: an indicator drawn with ::before or ::after is not detected.', s));
    if (s.covered || s.offscreen) result.findings.push(finding('focus-obscured', 'serious', '2.4.11',
      s.covered ? `While focused, this control is completely covered by ${s.covered}.` : 'While focused, this control is outside the visible area.',
      'Use scroll-padding for sticky bars, and do not leave off-screen or closed content in the tab order.', s));
    if (stops === 0) result.keyboard.first_stop = { target: s.target, html: s.html, hash: s.hash };
  }
  result.keyboard.stops = stops;
  result.keyboard.completed = completed;
  result.keyboard.not_reached = await page.evaluate(() =>
    window.__a11y.all.filter((el) => el.isConnected && el.checkVisibility({ visibilityProperty: true }) && !window.__a11y.seen.has(el))
      .map(window.__a11y.describe));

  // A skip link only works if focus really moves: pressing Enter must take the next Tab into the target.
  const first = result.keyboard.first_stop;
  await page.context().close();
  if (first && first.hash && first.hash.length > 1) {
    const p = await open(browser, url, { width: 1280, height: 720 });
    await p.keyboard.press('Tab');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(900);
    await p.keyboard.press('Tab');
    const landed = await p.evaluate((hash) => {
      const t = document.getElementById(decodeURIComponent(hash.slice(1)));
      const el = document.activeElement;
      return !!t && (t.contains(el) || !!(t.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
    }, first.hash);
    if (!landed) result.findings.push(finding('skip-link-target', 'serious', '2.4.1',
      `The first link points to ${first.hash}, but the next Tab after using it does not continue from there.`,
      'Make sure the target id exists, and give the target tabindex="-1" if focus does not move to it.', first));
    await p.context().close();
  }
}

async function reflow(browser, url, result) {
  const page = await open(browser, url, { width: 320, height: 640 });
  const measure = () => page.evaluate(() => {
    const limit = document.documentElement.clientWidth;
    const width = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    const scrollable = getComputedStyle(document.documentElement).overflowX !== 'hidden' && getComputedStyle(document.body).overflowX !== 'hidden';
    const shown = [...document.body.querySelectorAll('*')].filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    const wide = shown.filter((el) => el.getBoundingClientRect().right > limit + 1);
    const clipped = shown.filter((el) => {
      const c = getComputedStyle(el);
      return /hidden|clip/.test(c.overflowY) && el.clientHeight > 4 && el.innerText && el.innerText.trim() &&
        c.position !== 'fixed' && el.scrollHeight > el.clientHeight + 3;
    });
    const deepest = wide.filter((el) => !wide.some((o) => o !== el && el.contains(o)));
    return { limit, width, over: scrollable && width > limit + 1, wide: deepest.slice(0, 3).map(window.__a11y.describe), clipped: clipped.map(window.__a11y.describe) };
  });
  const before = await measure();
  if (before.over) result.findings.push(finding('reflow', 'serious', '1.4.10',
    `At 320px wide the page is ${before.width}px wide, so it scrolls sideways. Widest: ${before.wide.map((w) => w.target).join(', ') || 'not identified'}.`,
    'Let the content wrap or shrink. Data tables, maps and similar two-dimensional content are exempt.', before.wide[0]));

  await page.addStyleTag({ content: '*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}p{margin-bottom:2em!important}' });
  await page.waitForTimeout(400);
  const after = await measure();
  if (after.over && !before.over) result.findings.push(finding('text-spacing-overflow', 'serious', '1.4.12',
    `With WCAG text spacing at 320px the page grows to ${after.width}px. Widest: ${after.wide.map((w) => w.target).join(', ') || 'not identified'}.`,
    'Allow long words, emails and links to break (overflow-wrap: anywhere).', after.wide[0]));
  const known = new Set(before.clipped.map((c) => c.target));
  for (const el of after.clipped.filter((c) => !known.has(c.target)).slice(0, 10)) {
    result.findings.push(finding('text-spacing-clipped', 'serious', '1.4.12',
      'With WCAG text spacing applied, text in this element is cut off.', 'Use min-height instead of a fixed height, or remove overflow: hidden.', el));
  }
  await page.context().close();
}

async function main() {
  const [, , url, outfile] = process.argv;
  if (!url) {
    console.error('Usage: node interaction_checks.mjs <url> [outfile]');
    process.exit(1);
  }
  const result = { url, method: 'interaction', keyboard: {}, findings: [], error: null };
  let browser;
  try {
    browser = await chromium.launch();
    await Promise.all([keyboard(browser, url, result), reflow(browser, url, result)]);
  } catch (err) {
    result.error = String(err && err.message ? err.message : err);
  } finally {
    if (browser) await browser.close();
  }
  const output = JSON.stringify(result, null, 2);
  if (outfile) writeFileSync(outfile, output);
  else console.log(output);
}

main();
