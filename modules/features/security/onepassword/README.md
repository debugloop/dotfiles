# 1Password picker

The module installs the official 1Password desktop app and command-line
interface (CLI). Press `Mod+Ctrl+P` to open the picker with Fuzzel.
The personal Bitwarden picker remains on `Mod+P`.

- Enter: copy the selected password.
- `Alt+U`: copy the selected username.
- Escape: close the picker without changing the clipboard.

The picker lists Login and Password items. Each row shows the title and vault
name, not the password. Items with the same title remain separate.
The picker uses account, vault, and item IDs to fetch the selected field only.
It does not fetch every password to build the list.

When several accounts are available, choose an account first.
The picker searches only that account. It does not combine multiple
accounts or store the account choice. With one available account, it uses that
account directly. The `--account` argument selects an account without this prompt.

## Setup

1. Rebuild and apply the Delos configuration. The picker needs the NixOS CLI wrapper.
2. Open 1Password and sign in to an account.
3. In Settings, select Developer, then enable **Integrate with 1Password CLI**.
4. Leave the desktop app open, then press `Mod+Ctrl+P`.

The desktop app handles authentication and authorization. The picker does not
request your master password or create CLI session tokens. Automation tokens
and existing CLI session variables do not override desktop authentication.

The NixOS module enables system authentication for the main user. It persists
`.config/1Password` and `.config/op` under `/nix/persist`, with mode `0700`.
The picker calls `/run/wrappers/bin/op`, not the unwrapped Nix store binary.

## Clipboard behavior

Both passwords and usernames leave the clipboard after 30 seconds.
If another value replaces the credential, the picker leaves that value alone.
The timeout stops only this copy of `wl-copy`. It does not clear the global
clipboard or compare plaintext credentials with its current contents.

Sensitive clipboard marking tells Cliphist not to store the credential.
Other clipboard readers can still read it. The picker does not type credentials,
write them to temporary files, or save picker history. Fuzzel uses the host theme.
Errors do not include the CLI output or credential values.

## Commands

```sh
onepassword-picker
onepassword-picker --account WORK_ACCOUNT_ID
nix run .#onepassword-picker
```

Run the flake command from this checkout after the first NixOS rebuild.
The picker reports an error if CLI integration is unavailable. It does not
fall back to terminal authentication.
