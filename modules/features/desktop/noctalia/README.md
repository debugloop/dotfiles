# Noctalia workspace plugin

The `debugloop/workspaces` plugin replaces Noctalia's built-in workspace widget.
Home Manager installs it when the Noctalia module is enabled. The Home Manager
import in `modules/profiles/profile_client.nix` controls whether the shell is enabled.

## Behavior

- Show every workspace on the output that hosts the bar, including empty workspaces.
- Sort workspaces by their current Niri index.
- Use the shared icons from `../_workspace_icons.nix` for named workspaces.
- Use filled icons for named workspaces and stable outlined symbols for unnamed workspaces.
- Highlight the active workspace with a colored background.
- Use the microphone widget's error color for urgent icons without changing their background.
- Inherit the normal icon foreground from the native Noctalia color settings.
- Enlarge icons by 25% on hover without changing their colors or workspace slot sizes.
- Keep icon sizes unchanged on activation.
- Focus a workspace by its stable Niri ID on click.
- Scroll up or down to focus the previous or next workspace on the focused output.
- Remove names from empty inactive workspaces, as the Waybar `on-update` command does.
- Use a column on vertical bars and a row on horizontal bars.

The widget uses Noctalia's native icon font and inherits the bar content scale and
capsule styling. It adds no outer padding or separate list background. The house glyph
has a fixed 20% optical size boost, and the coffee cup has a fixed 10% boost.

## Workspace symbols

Named workspaces use filled native glyphs from the shared icon registry:

| Workspace name | Filled icon | Noctalia glyph |
| --- | --- | --- |
| `web` | House | `home-filled` |
| `personal` | Coffee cup | `mug-filled` |
| `comm` | Rectangular speech bubble with lines | `message-filled` |
| `square` | Bolt | `bolt-filled` |
| `triangle` | Heart | `heart-filled` |
| `hexagon` | Flame | `flame-filled` |

The registry keeps a matching text icon for the agent picker beside each native glyph.
Unknown workspace names use a filled circle. Workspace names and bindings stay unchanged.

Unnamed workspaces receive these 14 outlined glyphs in order:

01. Circle
02. Square
03. Triangle
04. Diamond (`square-rotated`)
05. Four-pointed Weather star (`flare`)
06. Guitar pick
07. Crescent moon
08. Pentagon
09. Droplet
10. Pac-Man ghost (`ghost-3`)
11. Leaf
12. Cube
13. Shield
14. Plain cloud (`cloud`)

`medical-cross` draws a six-armed emblem, not a hollow plus. Existing assignments
using it migrate directly to `flare`.

After those shapes, the pool continues with outlined circled numbers 1, 2, 3, and so on.
Counts above 9 use grouped circled digits, such as circled 1 and circled 0 for 10.
They fit the same workspace slot.

The shared service assigns symbols by Niri workspace ID, not index. A symbol stays
with its workspace across reordering, monitor moves, and event-stream reconnects.
All bar instances share one pool. New workspaces receive the first unused shape,
then an unused circled number when all shapes are taken.
Existing assignments do not shift when another workspace disappears.

Named workspaces retain their configured icons. Naming a workspace hides its assigned
symbol but reserves it. Removing the name restores that symbol. A workspace that
starts with a name receives no symbol until it becomes unnamed. During normal
operation, only deletion releases a symbol.

Assignments survive Noctalia restarts in `workspace-symbols.json` under the plugin's
persistent data directory. The default path is
`~/.local/state/noctalia/plugins/data/debugloop/workspaces/workspace-symbols.json`.
The boot ID, Niri socket path, and socket timestamp identify the session.
A new Niri session starts a fresh pool because workspace IDs do not persist across sessions.
Writes use an atomic rename. Failed writes retain the last valid file and retry.
If persistence is unavailable, symbols still remain stable while the plugin runs.
State files now store glyph names for shapes and counter values for numbers,
not positions in the pool. Reordering or extending the pool does not shift existing
shape assignments. Removed shapes receive free replacements without shifting the
remaining assignments. Old numeric state files migrate automatically. Old numbered placeholders receive free shapes when possible.

When a later update expands the pool, numbered workspaces can also receive new free
shapes. Ordinary workspace moves, deletions, and reconnects do not change surviving
assignments.

## Appearance settings

Middle-click the workspace widget to open its settings. Native **Color** controls
the normal foreground. **Icon color** can override it for all workspace glyphs.
**Urgent icon color** overrides both while a workspace is urgent, including when it
is active. **Capsule foreground** is the fallback when a capsule is
enabled and **Color** is unset. Capsule fill, opacity, border, and padding apply
to the whole list through Noctalia.

The state-color controls set individual workspace backgrounds and the urgent icon color:

| Setting | Configuration key | Default |
| --- | --- | --- |
| Active background | `focused_color` | `primary_container` |
| Occupied background | `occupied_color` | `#00000000` (transparent) |
| Empty background | `empty_color` | `#00000000` (transparent) |
| Urgent icon color | `urgent_color` | `error` (matches the microphone widget) |

Colors accept palette roles or fixed hex values. Each widget instance keeps its
own choices. Empty icons retain 55% opacity, including on hover. Urgent icons use
full opacity. Hover changes only icon size. Active backgrounds stay visible on hover.
The former **Change background on hover** setting is removed.

Urgency changes only the icon color. Active urgent workspaces keep **Active background**.
Inactive urgent workspaces keep their occupied or empty background. When urgency
clears, the icon returns to the native foreground. No glow, shadow, or Noctalia patch
is needed.

A saved `urgent_color` now sets the icon color, not its background. Reset that control
to use the theme's error color. The separate `urgent_foreground` setting is removed.

The same keys work under `[widget.<name>]` in TOML, or under
`programs.noctalia.settings.widget.<name>` in Nix. Use the instance name from the
bar layout, such as `workspaces` or `list`.

## Updates

One service reads the Niri event stream and supplies every widget instance. It
reconnects after a disconnection. A timer processes name removal, but does not
poll workspace status. Existing workspace shortcuts stay unchanged.

The package gives the service a content-versioned filename. Its fingerprint includes
helper files, runtime paths, and icons. Noctalia 5.4 otherwise keeps an old service
when a Nix update changes only the plugin symlink target. That stale service can
make every unnamed workspace show a circle. The changed entry path makes Noctalia
restart the service on config reload.

State callbacks in Noctalia 5.4 lack the bar context. The widget retains its
output and orientation across these callbacks, so workspace switches do not clear
the list. Unchanged views do not trigger another render.

## Activation

Rebuild the system to apply the configuration.

To restore the previous desktop, first restore any removed modules from Git.

1. Restore the disabled desktop imports in `modules/profiles/profile_client.nix`, including the lock and idle modules.
2. Comment out the Home Manager `noctalia` import.
3. Rebuild the system.

Keep the NixOS `noctalia` import to preserve its settings.

The Nix configuration enables the plugin and assigns its widget type to the
existing `workspaces` instance. Existing bar layouts that contain `workspaces`
keep that slot.

GUI overrides in Noctalia take precedence over the Nix configuration. If a saved
plugin list prevents this plugin from loading, run:

```sh
noctalia msg plugins enable debugloop/workspaces
```

If a GUI override also sets `widget.workspaces.type`, select **Waybar Workspaces**
for that slot or remove that override from `~/.local/state/noctalia/settings.toml`.
Keep other settings in that file.

## GUI settings snapshot

`_gui-settings.toml` stores an exact copy of Noctalia's GUI overrides. It includes
wallpaper paths. It does not expand built-in defaults or include the separate
Nix-generated configuration. Explicitly saved values can still equal their defaults.
Nix checks the snapshot with `builtins.fromTOML`.

The `noctalia-settings-sync.path` user unit watches the live `settings.toml`.
It starts a small copy service after each change, including atomic file replacements.
The service also copies settings at desktop startup. GUI changes then appear as Git
diffs without a plugin or a manual export.

The state path follows the Home Manager `home.sessionVariables.NOCTALIA_STATE_HOME`
value, then `home.sessionVariables.XDG_STATE_HOME`, then `xdg.stateHome`.
Empty values fall back to the next path. The Noctalia service uses the same path.
The repository path comes from `dotfiles.root`:

```text
modules/features/desktop/noctalia/_gui-settings.toml
```

The checkout directory must exist and be writable by your user. The copy service
checks TOML syntax before it replaces the snapshot. It keeps the original bytes,
uses an atomic rename, and leaves unchanged files alone. Missing live settings do
not erase the snapshot. Invalid settings leave the last valid snapshot unchanged.
The formatter excludes the snapshot.

Rebuild to install the watcher. To check its status, run:

```sh
systemctl --user status noctalia-settings-sync.path
journalctl --user -u noctalia-settings-sync.service
```

To copy the live settings immediately, run:

```sh
noctalia-settings-capture
```

Commit the snapshot regularly. It can contain display names, local paths, and
plugin settings. Review its changes before each commit.

Home Manager applies the build's snapshot on every activation, before it reloads
user services. It writes a mutable `settings.toml` with mode `0600` and marks setup
as complete. An activation dry run writes nothing.

If the live settings differ, activation saves them as `settings.toml.bak-<time>.<suffix>`
beside the settings file. It then replaces the settings file through an atomic rename.
The unique suffix prevents backups from overwriting each other.
Unchanged settings need no replacement or backup. The copy and restore commands
reject symbolic links and other non-regular files instead of writing through them.

Use the GUI to edit settings. The build's snapshot controls the next activation.
Before a rebuild, check the snapshot's Git diff. If copying fails, activation can
replace newer GUI changes with an older snapshot. Changes made during a build can
also be newer than that build's snapshot.
An older generation restores its own snapshot. The watcher then copies those
restored settings into the checkout.

The Nix wallpaper, idle, and integration settings stay separate. GUI overrides take
precedence over them. Noctalia installs enabled community plugins on startup, which
needs network access. Home Manager installs the local workspace plugin separately.
The `dmopp/settings-to-nix` plugin is no longer needed.

## Desktop integration

Noctalia replaces Waybar, awww, Mako, SwayOSD, Swaylock, Swayidle, and the Fuzzel
application launcher. Kanshi still manages monitor layouts. Its profiles no longer
run awww commands.

The wallpaper starts from `wallpaper.path`, unless a saved Noctalia override selects
another image. The overview backdrop follows `wallpaper.backdrop`.

Noctalia locks after five idle minutes and turns monitors off after six idle
minutes. While locked, the screen-off timeout is one minute. The native screen-off
action restores monitor power on activity and then refreshes Kanshi. Noctalia also
locks before suspend.

Desktop shortcuts:

| Binding | Action |
| --- | --- |
| `Mod+D` | Toggle the Noctalia launcher |
| `Mod+A` | Select an agent window with Noctalia |
| `Mod+Ctrl+Return` | Select a project and open Kitty |
| `Mod+Ctrl+V` | Toggle native clipboard history |
| `Mod+apostrophe` | Open the native calculator |
| `Mod+N` | Dismiss visible notifications |
| `Mod+Slash` | Lock |
| `Mod+Ctrl+Slash` | Lock and suspend |
| Volume keys | Adjust by 1%, or 5% with Shift |
| Mute keys | Toggle speaker or microphone mute |
| Play and Stop keys | Toggle playback, as before |
| Next and Previous keys | Change the media track |
| Brightness keys | Adjust brightness through Noctalia |
| `Mod+Ctrl+1` through `Mod+Ctrl+6` | Name workspaces |
| `Mod+Ctrl+0` | Remove the workspace name |
| `Mod+1` through `Mod+6` | Focus the matching named workspace |
| `Mod+Shift+1` through `Mod+Shift+6` | Move a window to the matching named workspace |

Workspace names and window movement still use Niri commands because Noctalia has
no equivalent named-workspace API. The bindings retain the previous behavior.
The agent and project pickers use `noctalia dmenu`. Each picker accepts only a row
from its original list. Agent rows include window IDs to distinguish duplicate titles.
An urgent agent has a dot before its title. Project rows quote paths to keep names
with tabs or newlines on one line.

Noctalia replaces Cliphist for clipboard history. Selection copies the item without
automatic paste. Existing Cliphist history does not move to Noctalia.

The old calculator, toolbox, and Bitwarden picker modules are removed. `Mod+P` has
no replacement binding. No password-manager plugin is enabled by this migration.
