# terminal-browser

The `terminal_browser` module installs terminal-browser on all hosts through
`profile_base`. The package uses upstream's Linux x86-64 release and its custom
Electron runtime. Stock Electron does not include the required Pixel API.

Try the package before a system rebuild:

```sh
nix run .#terminal-browser -- open https://example.org
```

Use a terminal with Kitty graphics support, such as Kitty or Ghostty. Without a
display server, upstream selects Chromium's headless backend. The package keeps
the Chromium sandbox enabled.

The module persists settings, browser profiles, and application state. The
package uses stable directory names so a Nix store path change does not select
a new browser profile.

Telemetry is off by default. Set `TERMINAL_BROWSER_NO_TELEMETRY=0` to use the
upstream telemetry settings.

The package disables automatic setup on first use. Upstream setup can install
agent skills and change editor settings. Run `terminal-browser setup` only if
you want these changes. The bundled skills are also available under
`lib/terminal-browser/skills` in the package output.

`bin/terminal-browser` is a small front end, `new-tab-guard.sh`. Upstream
`new-tab` opens a split pane when no browser runs in the current terminal tab.
When `open-window` is on `PATH`, the front end changes that case:

- With no browser open, it opens the browser in its own window through
  `open-window`.
- With one browser open elsewhere, it opens the tab there with `--browser`.
- With several, it exits with an error that lists their keys.

All other commands, and `new-tab --browser`, go to upstream unchanged.

The `terminal-browser upgrade` command exits with a message. Update the version,
download URL, and hash in `_package.nix` instead. The release hash comes from
<https://terminal-browser.sh/install>.

Build the package:

```sh
nix build .#terminal-browser
```
