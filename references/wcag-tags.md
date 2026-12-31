# WCAG version/level → axe-core tags

axe-core groups its rules under tags rather than one tag per WCAG version. To check a given version+level combination, pass axe-core the **union** of tags below (comma-separated to `run_axe_audit.mjs`'s second argument). Later WCAG versions are additive — 2.1 didn't remove any 2.0 criterion, 2.2 didn't remove any 2.1 criterion — so checking a newer version always includes the older tags too.

| Requested standard | Tags to pass |
|---|---|
| WCAG 2.0 A | `wcag2a` |
| WCAG 2.0 AA | `wcag2a,wcag2aa` |
| WCAG 2.0 AAA | `wcag2a,wcag2aa,wcag2aaa` |
| WCAG 2.1 A | `wcag2a,wcag21a` |
| WCAG 2.1 AA | `wcag2a,wcag2aa,wcag21a,wcag21aa` |
| WCAG 2.1 AAA | `wcag2a,wcag2aa,wcag2aaa,wcag21a,wcag21aa,wcag21aaa` |
| WCAG 2.2 A | `wcag2a,wcag21a,wcag22a` |
| WCAG 2.2 AA | `wcag2a,wcag2aa,wcag21a,wcag21aa,wcag22a,wcag22aa` |
| WCAG 2.2 AAA | `wcag2a,wcag2aa,wcag2aaa,wcag21a,wcag21aa,wcag21aaa,wcag22a,wcag22aa,wcag22aaa` |

A couple of things worth knowing before quoting axe-core results as gospel:

- **Coverage is partial by design.** axe-core's own documentation is explicit that automated testing can only ever catch a subset of WCAG success criteria — industry estimates land around 30–50% of criteria being reliably automatable at all (things like "is this alt text actually accurate" or "is the reading order meaningful" require a human). This isn't a bug in the tool or in this skill; it's why §4 of `SKILL.md` requires every report to state this plainly rather than let a clean axe run read as "fully compliant."
- **AAA tags exist but are thin.** Very few AAA criteria have automated checks at all (most AAA success criteria are inherently judgment calls — e.g. sign language interpretation, extended audio description). If asked to audit at AAA, say so in the report rather than implying the AAA tags give AAA-level confidence.
- **2.2 tag coverage is younger** than 2.0/2.1 in axe-core — a few of the newest WCAG 2.2 success criteria (e.g. Focus Not Obscured, Dragging Movements) may not have a mature automated rule yet depending on the installed axe-core version. Target Size (`target-size`) does run with the `wcag22aa` tag (checked on axe-core 4.13), and `interaction_checks.mjs` covers Focus Not Obscured for controls that are fully covered. Don't assume silence on one of these means "no issue" — flag it as needing manual review instead.
- **WCAG 2.2 removed 4.1.1 Parsing** (deprecated as obsolete now that browsers handle malformed HTML consistently). If auditing against 2.2 specifically, a 4.1.1 finding from axe-core (duplicate IDs etc.) is still worth fixing for robustness, but don't cite it as a WCAG 2.2 violation — cite it as a general HTML-validity best practice instead.
