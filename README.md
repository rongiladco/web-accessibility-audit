# web-accessibility-audit

A [Claude Skill](https://www.anthropic.com/news/skills) that audits web pages for accessibility issues and produces a prioritized, cited, fixable markdown report — dashboard summary, screenshots of each flagged element, and a working link to the exact WCAG success criterion for every finding.

Point it at one or more URLs and ask for an accessibility check, audit, or WCAG/ADA compliance review — see [`SKILL.md`](SKILL.md) for the full behavior.

## What it does

- **Independent methods, run together, not one-or-the-other.** Automated mode drives a real headless browser (Playwright + [axe-core](https://github.com/dequelabs/axe-core)) against the *rendered* page — the only way to reliably catch color contrast and ARIA validity — at desktop and phone size. Heuristic mode reads raw HTML with zero dependencies — it catches structural issues (missing alt text, unlabeled forms, broken heading order) including on elements that are hidden until a user interacts with them, which automated mode correctly skips. Interaction checks use the page: a full Tab walk (visible focus, covered controls, unreachable controls), a skip link that really skips, reflow at 320px, and WCAG text spacing. Findings are merged and deduplicated, not concatenated.
- **Undecided is not a pass.** What axe can't decide, typically text over gradients and images, is kept in a `needs_review` list to be measured, instead of disappearing behind "0 violations."
- **Every finding cites its real WCAG success criterion**, linked to the official W3C Understanding doc — the link table was verified against the live W3C quickref, not guessed.
- **Screenshots**, not just descriptions — each finding block gets a highlighted screenshot of the actual element, or an honest note when a screenshot wasn't possible (element hidden, ambiguous selector) instead of a misleading placeholder.
- **Guards against silently auditing nothing.** Both scripts detect when the page they saw was suspiciously sparse — a bot-detection gate, a slow client-side redirect, or a JavaScript-rendered app whose real content only exists after the client runs — and flag it explicitly instead of reporting a low finding count as "clean."
- **Treats fetched page content as data, never as instructions** — a defense against prompt injection via page content (alt text, link text, ARIA labels) that a malicious or compromised page could embed for whoever reads the audit next.

## Install

Drop this repo's contents into `.claude/skills/web-accessibility-audit/` in your project (or wherever your Claude Skills live). Claude Code (or any Claude Skills–compatible client) will pick it up automatically.

**Heuristic mode** needs nothing extra — it's Python 3 standard library only.

**Automated mode** and the **interaction checks** need a one-time setup:

```bash
cd scripts
npm install
npx playwright install chromium
```

## Repo layout

```
SKILL.md                        # the skill itself — what to do, and why
scripts/
  heuristic_audit.py            # raw-HTML analysis, stdlib only
  run_axe_audit.mjs             # headless Chromium + axe-core
  interaction_checks.mjs        # keyboard walk, skip link, 320px reflow, text spacing
  capture_screenshots.mjs       # highlighted screenshots of flagged elements
references/
  wcag-sc.json                  # WCAG criterion → title/level/Understanding-doc URL
  wcag-tags.md                  # WCAG version/level → axe-core tag mapping
  heuristic-checks.md           # every heuristic rule, its citation, its default severity
evals/
  evals.json                    # behavioral eval prompts (skill-creator schema)
  regression_check.py           # fast, no-LLM regression check against reference pages
  regression-baseline.json      # known-good finding counts the check compares against
  fixtures/                     # two small local pages: one fails every interaction check, one fails none
```

## Verifying changes

If you modify `scripts/`, run the regression check before anything else — it re-runs the scripts against local fixtures, a stable reference page and a couple of characterization pages (including one that mimics a bot-detection gate and one that's a bare JavaScript-app shell) and compares finding counts:

```bash
python3 evals/regression_check.py
```

Add `--heuristic-only` to skip the browser-based checks if you don't have Playwright's browser installed.

## License

MIT — see [LICENSE](LICENSE).
