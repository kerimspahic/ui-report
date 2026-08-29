# Presets

A preset is a block of defaults for one kind of application: where its sign-in
form lives, the command that serves it, the paths a crawler must not follow.
Name one with `"preset": "rails"` in `uireport.config.json` — or let
`uireport init` recognise the project and set it for you.

Precedence is preset, then your config, then command-line flags, so a preset
never overrides something you wrote yourself. A new preset is a JSON file in
this directory with the same shape as the config; nothing else has to change.

`rails` is the only one so far. See **Presets** in the project README.
