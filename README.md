# ui-report

Compares two versions of a web application and writes a report of
**what changed on screen** and **what changed in the steps** — as one
self-contained, interactive HTML page.

It carries its own Playwright and axe-core, so it never depends on — or
disturbs — whatever the application under test has installed. Browser binaries
are not downloaded either: it drives the Chrome already on the machine.

It is a plain command-line tool. No model is involved at any point, so a report
over two hundred changed files costs nothing but wall-clock time.

The report is written for QA and for customers. It contains no files, no code,
no function names, no branches and no commits — only what a person using the
application could see for themselves.

**[See what the report looks like →](https://kerimspahic.github.io/ui-report/)**
That page is a real report, made by comparing two versions of a small made-up
inventory app.

![The top of a report: the verdict, the impact bar and the counts](docs/screenshots/report-overview.png)

| | |
| --- | --- |
| ![One screen: plain sentences, then the two versions side by side](docs/screenshots/report-screen.png) | ![The header and pager changed on all five screens, described once under Shared changes](docs/screenshots/report-shared-changes.png) |
| ![The zoomed view, with before, after and the difference on one canvas](docs/screenshots/report-zoom.png) | ![The same report at phone width](docs/screenshots/report-mobile.png) |

---

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/kerimspahic/ui-report/main/bin/install | bash
```

Then open a new terminal. If you would rather read the script before running it,
or want the checkout somewhere of your own choosing:

```bash
git clone https://github.com/kerimspahic/ui-report.git
cd ui-report && ./bin/install
```

Both do the same five things:

| | |
| --- | --- |
| clone | `~/.ui-report/repo` — skipped when you ran it from a clone |
| install | `playwright` and `axe-core`, inside that checkout only |
| link | `~/.ui-report/uireport` → the CLI |
| alias | `uireport` in `.zshrc` and `.bashrc` — `--no-alias` to skip |
| skill | `~/.claude/skills/ui-report`, so [Claude Code can drive it](#using-it-with-claude-code) — `--no-skill` to skip |

The command is a symlink **into a checkout**, so `git pull` in it — or re-running
the one-liner, which pulls — puts everyone on the same version.

### Requirements

- **Node 18 or newer**, and **git** — git is also how the older version is checked out.
- **Google Chrome.** Both versions are photographed in the same engine, and by
  default that is the Chrome already on your machine, so nothing is downloaded.
  Without Chrome, run `npm run browsers` in the checkout and set
  `"browser": "chromium"` in your config.

The installer checks all of these and says which is missing.

### Updating and removing

```bash
git -C ~/.ui-report/repo pull            # update
rm -rf ~/.ui-report ~/.claude/skills/ui-report   # remove, then drop the alias from .zshrc
```

---

## Quickstart

Five minutes, in the project you want a report for. Nothing here switches your
branch or touches your running application.

**1. Have the version you are reviewing running.** Whatever you already do —
`bin/rails server`, `npm run dev`. That address is the "after".

**2. Write a config.**

```bash
cd ~/code/my-app
uireport init
```

It writes `uireport.config.json`, detects a preset where it can, picks your
trunk branch to compare against, and prints the fields you still have to fill
in. Normally there are two:

- **`serve.command`** — how to start this application, with `{port}` where its
  port goes. A preset supplies this; without one it is yours to write.
- **`auth.email` / `auth.password`** — or export `UIREPORT_EMAIL` and
  `UIREPORT_PASSWORD` instead, so the config file can be committed. If the
  application has no sign-in, set `"auth": { "enabled": false }`.

A finished config for a Rails app is three lines, because the preset carries the
rest:

```jsonc
{
  "preset": "rails",
  "after": { "url": "http://localhost:3000" },
  "before": { "source": "ref", "ref": "main" }
}
```

And for an application with no preset:

```jsonc
{
  "after":  { "url": "http://localhost:3000", "label": "New" },
  "before": { "source": "ref", "ref": "main", "label": "Current" },
  "serve": {
    "command": "npm run start -- --port {port}",
    "prepare": ["npm ci", "npm run build"],
    "copy": [".env"],
    "healthPath": "/healthz"
  },
  "auth": { "enabled": false }
}
```

**3. Find the screens.**

```bash
uireport crawl --write
```

It follows links from `/` and writes what it finds into the config. Read the
list and delete what does not belong in a report.

**4. Run it.**

```bash
uireport run --open
```

The path of the finished report goes to stdout, so the same command drops into
a script or a CI step unchanged.

Add `tmp/ui-report/` and `.uireport-baseline/` to the project's `.gitignore`.

### The rest of the commands

```bash
uireport record "Pay a bill"   # click a path once; it is saved and replayed
uireport render                # rebuild the report from the last run, no capture
uireport approve               # make this version the baseline for later runs
uireport runs --open           # every run so far, on one page
uireport                       # every command and flag
```

### While you work

A full run boots the other version and photographs every screen three times.
While you are changing things, two flags make it a matter of seconds:

```bash
uireport run --changed                 # only the screens that differ from main
uireport run --before last --changed   # only what your latest edit changed
```

- **`--changed`** looks at every screen in both versions first — words, boxes
  and styles, hashed — and only captures and compares the ones whose hash
  differs. Screens it skips are listed as identical. It errs towards "changed":
  a false alarm costs one full capture, never a missed change.
- **`--before last`** compares against your previous run instead of a branch:
  the "before" pictures are the ones already on disk, so nothing is checked out
  or started. Each screen is compared with the last time it was captured.

### If the first run goes wrong

| | |
| --- | --- |
| `serve.command is not set` | `before.source` is `"ref"`, so it needs the command that starts the other version. Or pass `--before url:http://…` for something already running. |
| `sign-in failed` | Check `auth.loginPath` and the three selectors under `auth`. A preset sets these. |
| `auth.email is not set` | Fill it in, export `UIREPORT_EMAIL`, or set `auth.enabled` to `false`. |
| **Every screen reports as changed** | The older version is almost certainly rendering unstyled. `serve.prepare` has to build anything gitignored that the app needs — a compiled stylesheet, an asset bundle. |
| `cannot find "main" in this repository` | `before.ref` names a branch this checkout does not have. |

---

## Using it with Claude Code

The installer links a skill into `~/.claude/skills/ui-report`, so Claude Code
picks the tool up in **every** project on the machine. There is nothing to
configure per repository — ask in plain language:

> compare this branch against main and give me a change report

> what changed on screen since main? just the settings screens

> add the checkout dialog to the report, both desktop and mobile

> the crawl found twelve screens, drop the admin ones and run it again

Claude writes and edits `uireport.config.json`, runs the CLI, waits for it, then
reads the findings back to you and hands you the path to the report.

**No model runs inside the tool.** Claude sets it up and reads the result; the
comparing itself is ordinary code. A report over two hundred screens costs the
same handful of tokens as a report over two — which is why it is worth asking
for the whole application rather than a page at a time.

Two things worth knowing, both of which the skill already tells Claude:

- **It reads `run.json`, not `report.html`.** The HTML inlines every screenshot;
  opening it would flood the session for no benefit. Every finding is in
  `tmp/ui-report/latest/run.json` as data.
- **It never asks you to switch branches.** The older version is served from a
  throwaway worktree on a free port. Your checkout and your running app are left
  alone, including when a run is interrupted.

If Claude says it cannot find the tool, either the installer ran with
`--no-skill` or it is not installed. Re-run the one-liner. Any other agent, or a
script, can call it directly — the `uireport` alias exists only in an
interactive shell:

```bash
node ~/.ui-report/uireport run
```

---

## What it compares

### The two versions

`before.source` decides what the new version is measured against:

| Source | What it means |
| --- | --- |
| `ref` | A git ref — a branch, a tag, a commit. The default, and the one to use. |
| `url` | Anything already served, on this machine or elsewhere. |
| `baseline` | The last approved run, stored in `.uireport-baseline/`. |
| `last` | Your previous run's pictures. No second server. Also `--before last`. |

### How a ref is served

The code you are running is the version under review; the ref is what it is
measured against. To produce that other version the tool checks the ref out as a
**detached git worktree in a temporary directory** and serves it on a free port,
using `serve.command`. Your own checkout is never touched — not stashed, not
switched — and the app you already have running keeps running.

The checkout is served against **the same database** as the version under
review: `serve.copy` carries `.env` and any other untracked file it needs to
boot across from your working copy. Same records on both sides is the whole
point — anything the report shows is then the change itself, rather than two
databases disagreeing about how many rows a table has.

```jsonc
"before": { "source": "ref", "ref": "main", "label": "Current" },

"serve": {
  "command":  "<how to start your app>  -p {port}",  // {port} and {dir} are filled in
  "prepare":  ["<install deps>", "<build assets>"],  // run once in the checkout
  "copy":     [".env"],          // untracked files it needs in order to boot
  "link":     ["node_modules"],  // symlinked rather than reinstalled
  "healthPath": "/up",           // a path that answers 200 once it is ready
  "readyTimeout": 300000
}
```

`prepare` matters more than it looks. Anything gitignored but required to render
is absent from a fresh checkout — a compiled stylesheet, a built asset bundle,
installed packages. Miss one and the whole "before" side renders unstyled, and
every screen on it reports as changed.

**Cleanup is guaranteed.** The server is killed as a process group and the
worktree removed when the run ends, including on `Ctrl-C` and including when the
run fails. A checkout left behind by a run that was killed outright is swept at
the start of the next one.

`uireport approve` promotes the current new version to that baseline, which
turns the tool into a regression check: every later run reports what changed
since the last version somebody signed off.

### On each screen

Every screen is opened in both versions at the same size, with animations off
and a fixed clock, then measured element by element.

- **Appeared / disappeared** — with their position.
- **Moved** — from where, to where, and by how far. Drawn on the picture as an
  outline of the old position with an arrow to the new one.
- **Resized** — was 320 × 88, now 320 × 140.
- **Restyled** — text colour, size, spacing, borders, corners, shadows, layout.
  Raw before-and-after values with colour swatches, and no opinion attached.
  A colour written as `oklch()` on one side and `rgb()` on the other is
  compared as the colour on screen, so a stylesheet rewrite alone is not a
  change.
- **Wording** — the exact text before and after. A button that is gone with a
  button of the same kind new in about the same place, sharing a word —
  "Save" and "Save changes" — is one button renamed, not one removed and one
  added.
- **Tables** — rows are paired by what they hold, not by where they sit. A
  table sorted another way is one sentence, *"The table lists its rows in a
  different order"*, rather than every cell reworded. A new or removed column
  is reported once, by its heading, not cell by cell.
- **Fit** — text that wraps onto more lines, no longer fits across, or now runs
  into the text beside it, such as a long name spilling over the next cell.
- **Controls** — became unavailable, became required, changed where it goes,
  gained or lost choices in a dropdown.
- **Order** — the sequence controls are met in, which is also the tab order.
- **Validation** — each form is submitted empty and whatever the application
  says back is compared.
- **Readability** — the contrast of every piece of text, and anything that
  dropped below the readable minimum.
- **Reach** — how much of a scrolling card a person meets before scrolling, and
  whether that got worse.
- **The picture itself** — what percentage of the *shared* area differs, with a
  difference image: pink for changed pixels, blue for area that exists in only
  one of the two. When one card is taller, that extra region is extra content,
  not a change, and it is never counted as one.
- **Narrow widths** — each screen is narrowed step by step (`widths.list`,
  1440px down to 320px by default) in both versions, watching for the page
  scrolling sideways, a control running off the edge, two controls on top of
  each other, and words cut off. Anything already true at full width is the
  design and is left out; a width where the new version breaks and the old one
  held is reported, with both versions pictured at that width. It is on by
  default; `--no-widths` skips it for one run, `"widths": { "enabled": false }`
  for good.

### Along a path

A path is a sequence of screens. Record one by clicking through it, and it is
replayed against both versions. Comparing the two sequences is what turns

> A → B

into

> A → **C** → B

An inserted confirmation, a removed step, a dialog that now appears in the
middle — those are found mechanically, by walking both and comparing where you
end up, never by reading the application's source.

If a path cannot be walked in one of the two versions, that is reported as such.
It is never reported as a change.

---

## Configuration

`uireport.config.json` at the project root. Everything has a default; the file
only has to say what differs.

```jsonc
{
  "preset": "rails",             // defaults for one kind of app; see presets/

  "after":  { "url": "http://localhost:3000", "label": "New" },
  "before": { "source": "ref", "ref": "main", "label": "Current" },
  "serve":  { "command": "<start the app> -p {port}", "prepare": [ ... ] },

  "auth": { "enabled": true, "email": "...", "password": "..." },

  "browser": "chrome",           // or "chromium", "firefox", "webkit"
  "defaultViewports": ["desktop"],
  "crawl": { "enabled": true, "start": ["/"], "maxScreens": 25 },

  "screens": [ ... ],
  "flows":   [ ... ],
  "volatile": [ ... ],
  "redact":  { "enabled": true, "selectors": [] }
}
```

Credentials can come from `UIREPORT_EMAIL` / `UIREPORT_PASSWORD` instead, so
the config file can be committed. An application with no sign-in sets
`"auth": { "enabled": false }`.

### Presets

A preset is a block of defaults for one kind of application: where its sign-in
form lives, the command that serves it, the paths a crawler must not follow.
`"preset": "rails"` is the only one so far, and `uireport init` sets it by
itself when it recognises the project.

Precedence is **preset, then your config, then the command-line flags** — so a
preset never overrides something you wrote by hand, and a key you leave out of
your config is the preset's to fill. A new preset is a JSON file in `presets/`
with the same shape as a config; nothing else has to change.

### Screens

A screen is a path plus any number of **states**. Every state is captured at
every viewport listed for that screen.

```jsonc
{
  "name": "Order details",
  "path": "/orders",
  "clip": "#dialog > *",          // shoot this element, not the whole page
  "waitFor": "#dialog > *",
  "viewports": ["desktop", "mobile"],
  "states": [
    { "name": "Open",     "steps": [{ "frame": "#dialog", "src": "/orders/183" }] },
    { "name": "Cancelled","steps": [{ "frame": "#dialog", "src": "/orders/79" }] }
  ]
}
```

#### Cards that scroll inside themselves

A dialog with `max-height` and `overflow-y: auto` shows a fraction of what it
holds, and a screenshot of it is a screenshot of that fraction. Before
capturing, the tool lifts the constraint — on the card, on anything scrolling
within it, and on any fixed ancestor that would clip it — so the whole thing is
laid out and photographed. Both versions get identical treatment, so the
comparison stays fair.

How much was hidden is kept and reported, because it is a finding in its own
right: *"a person sees the top 808px of 993px before scrolling, and 810px of
1763px in the new version."* A card that starts needing scrolling, or grows by
more than 200px, is added to the checklist at the end.

`expand` is on by default for a clipped screen and off for a whole page, where
relaxing every scroller would rearrange furniture nobody asked about. Set
`"expand": false` on a screen or state to capture it exactly as it appears.

If the clip lands on a full-screen scrim rather than the card it is dimming,
the tool steps inside to the card by itself.

### Steps

The same vocabulary drives states and recorded paths.

| Step | Does |
| --- | --- |
| `{ "goto": "/path" }` | navigate |
| `{ "click": "<selector>" }` | click the first *visible* match |
| `{ "fill": "<selector>", "value": "…" }` | type |
| `{ "select": "<selector>", "value": "…" }` | choose |
| `{ "check": … }` / `{ "uncheck": … }` | tick |
| `{ "press": "Enter", "selector": "…" }` | key |
| `{ "wait": "<selector>" }` or `{ "wait": 500 }` | wait |
| `{ "scrollTo": "<selector>" }` | scroll into view |
| `{ "frame": "#dialog", "src": "/path" }` | point a frame element at a URL, opening a dialog in place |
| `{ "eval": "…" }` | escape hatch |

### Keeping noise out

Three separate mechanisms, for three different problems:

- **`volatile`** — selectors whose content changes on its own: clocks, relative
  times, unread counts. Masked before the picture comparison *and* excluded from
  the element comparison entirely.
- **Repeating rows** — three or more siblings of the same shape are treated as
  one list. The report gives the count and compares a representative row's
  layout, not each row's contents. Without this, two copies holding different
  records report every table row as an addition. A block of labelled fields has
  the same shape as a list, so a group whose words mostly survive between the
  two versions is compared field by field instead.
- **`redact`** — selectors painted out of the picture, plus patterns scrubbed
  from captured text before anything is written to disk.

The comparison also leaves out, without being told to:

- times of day and relative times ("5 minutes ago"), as text;
- anything that moved only with its container, or only because something above
  or beside it changed size — counted in one line, not listed;
- elements with nothing to call them by: icons, empty wrappers;
- the contents of something new or gone, which is reported once as a section.

A pair of elements matched on structure alone has to sit where it should and
share its wording; otherwise it is reported as one thing gone and another new,
never as a reword. A screen where fewer than half of its named elements
survive is marked **redesigned**, and its summary leaves out moves, sizes and
styling, which would only describe the rebuild.

> **Before sharing a report outside the team**, set `redact.selectors` to cover
> customer names. The built-in pattern catches email addresses. Anything shaped
> like an account number or a national identifier is particular to your
> application, so it goes in `redact.patterns` — the list replaces the built-in
> one, so keep the email entry. No pattern finds a person's name reliably; that
> one is a selector, and it has to be yours.

### When the two sides hold different records

With `before.source: "ref"` both sides share one database, so this does not
arise — which is the reason to prefer it. It does arise with `url` and with
`baseline`, where the other version may be reading its own records, and an
address alone cannot tell the tool which. Layout, wording, controls,
readability and paths are compared regardless — but list *lengths* will differ
for reasons that have nothing to do with the change.

Rather than guess, the report states the uncertainty on its methodology page,
and repeating rows are reported as a count instead of row by row (see
**Keeping noise out**), so a table holding different records cannot masquerade
as twenty added elements.

---

## Output

```
tmp/ui-report/<timestamp>/
  report.html     one self-contained page, images inlined
  run.json        every measurement, for scripting
  shots/          before, after, and the difference images (PNG, plus the
                  compressed copies the report embeds)
  flows/          a screenshot of every step of every path
  verdict.json    the one-line verdict and counts, for the page of all runs
tmp/ui-report/index.html -> every run, newest first, with its verdict
tmp/ui-report/latest     -> the newest run
```

That lives inside the project being reported on, so `tmp/ui-report/` and
`.uireport-baseline/` belong in its `.gitignore`.

There is no PDF any more. Earlier versions printed one from the same page; it
is gone, along with `--no-pdf` and `output.pdf`. The HTML page is the report.

The page opens on a verdict — one sentence and a bar that sorts every screen
by impact: **Broken** (no longer opens), **Needs attention** (something left
the screen, got harder to read, or gained an accessibility problem), **Works
differently** (controls, forms, keyboard order or fit changed), **Looks
different** (appearance, wording, layout only) and **Identical**. Below it, a
row of counts, then one card per changed screen, worst first, each with a
picture opened on the part that changed. After the screens come **Narrow
screens** (the widths where the new version breaks), **Worth a human look** (the
findings a picture cannot settle, as a checklist) and **How this was compared**.

Each screen opens with a few plain sentences: what broke, what left, what
changes how it behaves, and only then how it looks. A screen captured at several
sizes is one section with a switch between them; a finding true at only one
size says so. A change found on several screens — usually one component, such
as a pager, changed once — is described once under **Shared changes** and left
out of each screen. The pictures have three views — side by side, a slider that
wipes between the two, and the difference image — with markers only on what the
sentences mention. Where the changes sit together on a long screen, the side by
side opens on that band, with a button for the whole screen. Every measurement
sits below in a collapsed section.

**Click any picture to zoom.** The zoomed view opens on the spot you clicked
and holds before, after and the difference on one canvas: <kbd>1</kbd>
<kbd>2</kbd> <kbd>3</kbd> switch between them, <kbd>space</kbd> flips before
and after at the same zoom and position, scrolling pans, pinch or
<kbd>ctrl</kbd>+scroll zooms, <kbd>0</kbd> fits, <kbd>Esc</kbd> closes.
<kbd>c</kbd> (or **Copy image**) copies exactly what is on screen — before and
after side by side, labelled, with the markers — ready to paste into a message,
a pull request or a ticket.

Screenshots are embedded once each, as WebP (JPEG for pages taller than WebP
allows), and drawn only as they scroll into view — a report is roughly a
quarter of the size it would be with PNGs, and opens at once however long it
is.

`run.json` holds the whole comparison as data. A wrapper that wants captions in
prose can hand the summary to a model; the tool itself never does.
