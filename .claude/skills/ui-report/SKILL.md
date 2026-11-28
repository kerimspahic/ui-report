---
name: ui-report
description: Produce a visual and behavioural change report — a self-contained HTML page showing what changed on screen (moved, resized, restyled, appeared, disappeared, no longer fits) and what changed in the steps (A→B became A→C→B) between two versions of a web application. Use whenever the user asks to compare versions visually, wants before/after screenshots of a UI change, asks for a change report for QA or a customer, mentions "visual diff", "before and after", "what changed on screen", "show the redesign", or wants to check a redesign for regressions. Also use to set up, extend, or debug that tool's configuration.
---

# Visual and behavioural change reports

`uireport` compares two versions of a running web application and writes a
report for **QA and customers**. It is a plain CLI — no model runs inside it, so
a report over hundreds of screens costs no session tokens. Your job is to
configure it and read back what it found, not to do the comparing yourself.

The tool is installed at `~/.ui-report/uireport`, a link into its checkout
(`~/.ui-report/repo` when installed by the one-liner). Full documentation is
that repository's `README.md`; `presets/` holds the defaults for each kind of
application.

## The one rule about content

The report never contains code, files, line counts, function names,
deprecations, branches or commits. If the user asks to add something of that
kind, say it does not belong in this artefact and offer it separately. What the
report may contain is anything a person using the application could see:
layout, wording, controls, steps, readability.

## Running it

```bash
node ~/.ui-report/uireport init           # first time in a project
node ~/.ui-report/uireport run            # everything in the config
node ~/.ui-report/uireport run --screens /a,/b
node ~/.ui-report/uireport crawl          # discover screens, print them
node ~/.ui-report/uireport render         # rebuild the report, no re-capture
node ~/.ui-report/uireport run --changed                 # skip screens that look identical
node ~/.ui-report/uireport run --before last --changed   # what the latest edit changed; no second server
node ~/.ui-report/uireport runs           # page listing every run
```

When the user is iterating ("what did that change do?", "check it again"),
prefer `--before last --changed`: it compares against the previous run's
pictures and only captures screens that differ, so it takes seconds. Use a full
run against the trunk branch for the report someone else will read.

Width problems are in `run.json` under `widths` (both sides, per width) and in
the report's "Narrow screens" section. `--no-widths` skips that pass.

Call it by absolute path — the `uireport` alias only exists in the user's
interactive shell. If `~/.ui-report/uireport` does not exist, the tool is not
installed: point the user at the install one-liner in the project README. Run it in the foreground and
wait: a full run takes minutes, not seconds.

Every screen state is captured three times — once on each side, then once more
on the new build. That third pass is what tells the tool what a screen does when
*nothing* has changed, so it can ignore restless elements and drop findings that
do not reproduce. `--no-learn` skips it and saves about a third of the run time.

## The two versions

The "after" is whatever `after.url` points at — the application the user already
has running, on the branch they are working on. The "before" is a **git ref**
(`before.ref`, typically the trunk branch): the tool checks it out as a detached
worktree in a temporary directory, serves it on a free port against **the same
database**, and destroys both when the run ends. Nothing about the user's
checkout changes, and the run cleans up on `Ctrl-C` and on failure.

So the normal case needs no setup — the user does not have to start a second
copy of the application, and must **never** be asked to switch branches.

- Compare against something else: `--before <ref>` or `--before url:http://…`
- `serve.command` and `serve.prepare` boot the other version. **`prepare` must
  build anything gitignored that the application needs to render** — a compiled
  stylesheet, a JS bundle. Miss it and the "before" side renders unstyled and
  every screen falsely reports as changed. This is the single most common way to
  get a wrong report.
- `preset` in the config supplies the framework-shaped defaults (sign-in path,
  serve command, health path, crawl exclusions). Check `presets/` before writing
  those by hand.

## Reading the result

Do not open `report.html` — it inlines every screenshot and will flood the
session. Read `<output.dir>/latest/run.json`, which holds the same findings as
data:

```bash
node -e "const r=require('./tmp/ui-report/latest/run.json');
for (const s of r.summary) console.log(s.screen, s.state, s.viewport, s.pixels+'%', JSON.stringify(s.counts));
console.log(r.flows.map(f => f.name + ': ' + f.headline));"
```

Then tell the user what changed and hand them the report path.

`counts` names each kind of finding: `fit` is text that no longer fits its
space, `barriers` accessibility rules that fail more often than before, `lists`
a change in how many repeated rows there are, `resorted` tables that list the
same rows in another order, `reach` how much of a scrolling card a person meets
before scrolling.

## When the numbers look wrong

- **Every screen changed.** Suspect the before side rendering unstyled — check
  `serve.prepare` builds the stylesheet. Also check the app under test was
  restarted after the last edit; stale views produce enormous false diffs.
- **A screen that should be identical reports changes.** Something on it moves
  on its own. The third pass catches most of this; add a selector to `volatile`
  for what it misses.
- **A screen reports an error.** That is a finding, not a fault: it means the
  page answered 4xx/5xx on one side. It is excluded from the change counts.
- **Every row of a table reports as new.** Only possible when the two sides have
  separate databases (`before.source` of `url`). With a git ref they share one.
- **A path reports steps that disappeared.** Check `flows[].beforeFailed` and
  `afterFailed` first — a replay that could not run is reported as "not
  compared", and a claim of change on top of that is a bug worth fixing rather
  than working around.

## Setting up a new screen

Anything the user can reach by URL is one line. States are for what needs a
click, a hover, or focus first:

```jsonc
{
  "name": "Customer row",
  "path": "/customers",
  "clip": "table",                       // photograph the table, not the page
  "waitFor": "tbody tr",
  "viewports": ["desktop", "mobile"],    // truncation is a narrow-width problem
  "states": [
    { "name": "Resting" },
    { "name": "Hovered", "steps": [{ "hover": "tbody tr td a[href]" }] },
    { "name": "Focused", "steps": [{ "focus": "tbody tr td a[href]" }] }
  ]
}
```

If the application opens dialogs inside a frame rather than at their own address
(Turbo, HTMX), point the frame at the endpoint and clip to the card:

```jsonc
{ "name": "Details", "path": "/payments",
  "clip": "turbo-frame#modal > *", "waitFor": "turbo-frame#modal > *",
  "states": [{ "name": "Declined",
    "steps": [{ "frame": "turbo-frame#modal", "src": "/payments/79" }] }] }
```

Cards that scroll inside themselves are expanded before capture, so the whole
card is photographed rather than the ~800px a viewport shows. On by default
whenever `clip` is set.

Record IDs must exist on **both** sides. Prefer ids that have been around a
while, and check a state that fails to open before assuming it is a finding —
"could not be opened in either version" means the config is wrong, not the app.

## Before a report leaves the team

`redact.selectors` must cover customer names — the built-in pattern catches
email addresses, and a project that handles identifiers or account numbers adds
those patterns to its own config. Names need a selector; no pattern finds them.
Say this out loud when the user mentions sending a report to a customer.
