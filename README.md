This is my modest collection of dotfiles and nix configs, feel free to copy from it like I did from so many sources over
time.

Supersedes my old dotfiles repo which was managed using chezmoi.

## Update Pi

After publishing Pi, run these commands from this checkout:

```sh
tack update pi && nh os switch .
```

This updates `.tack/pins.lock.json` and builds from that pin. Review and commit
the lock change to use the same Pi revision in CI and on other hosts.

The Git pre-push hook checks the published Pi pin when pushing to `main`.
If Tack updates the pin, the hook leaves the change uncommitted and asks you
to commit it before retrying the push. It also warns about uncommitted edits
in the local Pi checkout. Install the hook in a new checkout
from the repository root:

```sh
ln -s ../../.githooks/pre-push .git/hooks/pre-push
```

When `dotfiles.pi.checkout` is set, Pi loads extensions, skills, and prompts
from that checkout. Reload Pi after edits. To test changes to Nix packaging or
launchers before publishing, run:

```sh
nh os switch --override-input pi "git+file://$HOME/code/pi" .
```

Git includes tracked files in the override. Stage new files first. The override
applies to this build only. It does not update the Tack pin.
