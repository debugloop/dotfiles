_: {
  flake.modules.homeManager.television = {pkgs, ...}: {
    programs.nix-search-tv = {
      enable = true;
      enableTelevisionIntegration = true;
      settings.indexes = ["nixpkgs" "nixos" "home-manager"];
    };

    programs.television = {
      enable = true;
      enableBashIntegration = false;
      enableZshIntegration = false;
      enableFishIntegration = false;
      enableNushellIntegration = false;
      extraPackages = with pkgs; [fd bat ripgrep git gh jq less systemd coreutils gnused];
      channels = {
        gh-prs = {
          metadata = {
            name = "gh-prs";
            description = "Browse open GitHub pull requests for the current repository";
            requirements = ["gh" "jq"];
          };
          source = {
            command = ''gh pr list --state open --limit 100 --json number,title,author | jq -r '.[] | "\(.number) \(.title | gsub("[[:cntrl:]]"; " ")) @\(.author.login)"' '';
            output = "{0}";
          };
          preview.command = "gh pr view '{0}'";
          keybindings = {
            ctrl-o = "actions:open";
            ctrl-v = "actions:diff";
          };
          actions = {
            open = {
              description = "Open the pull request in the browser";
              command = "gh pr view '{0}' --web";
              mode = "execute";
            };
            diff = {
              description = "View the pull request diff";
              command = "gh pr diff '{0}' --color always | less -R";
              mode = "execute";
            };
          };
        };
        gh-issues = {
          metadata = {
            name = "gh-issues";
            description = "Browse open GitHub issues for the current repository";
            requirements = ["gh" "jq"];
          };
          source = {
            command = ''gh issue list --state open --limit 100 --json number,title,author | jq -r '.[] | "\(.number) \(.title | gsub("[[:cntrl:]]"; " ")) @\(.author.login)"' '';
            output = "{0}";
          };
          preview.command = "gh issue view '{0}'";
          keybindings.ctrl-o = "actions:open";
          actions.open = {
            description = "Open the issue in the browser";
            command = "gh issue view '{0}' --web";
            mode = "execute";
          };
        };
        journal = {
          metadata = {
            name = "journal";
            description = "Browse journal identifiers and recent logs";
            requirements = ["journalctl"];
          };
          source.command = "journalctl --field SYSLOG_IDENTIFIER --no-pager | sort -f";
          preview.command = "journalctl -b --no-pager -o short-iso -n 50 SYSLOG_IDENTIFIER='{}'";
          keybindings.ctrl-l = "actions:logs";
          actions.logs = {
            description = "Follow logs for the selected identifier";
            command = "journalctl -f SYSLOG_IDENTIFIER='{}'";
            mode = "execute";
          };
        };
        systemd-units = {
          metadata = {
            name = "systemd-units";
            description = "Inspect system service status";
            requirements = ["systemctl"];
          };
          source = {
            command = "systemctl list-units --type=service --all --no-pager --no-legend --plain";
            display = "{0}";
            output = "{0}";
          };
          preview.command = "systemctl status '{0}' --no-pager";
        };
        git-worktrees = {
          metadata = {
            name = "git-worktrees";
            description = "Browse worktrees with commit and status previews";
            requirements = ["git"];
          };
          source.command = "git worktree list --porcelain | sed -n 's/^worktree //p'";
          preview.command = "git -C '{}' log --oneline -10 --color=always && git -C '{}' status --short";
        };
        git-stash = {
          metadata = {
            name = "git-stash";
            description = "Browse stash entries and their patches";
            requirements = ["git"];
          };
          source = {
            command = "git stash list --format='%gd %s'";
            output = "{0}";
          };
          preview.command = "git stash show --patch --color=always '{0}'";
        };
        git-reflog = {
          metadata = {
            name = "git-reflog";
            description = "Browse reflog entries and their commits";
            requirements = ["git"];
          };
          source = {
            command = "git reflog --format='%h %gd %gs'";
            output = "{0}";
          };
          preview.command = "git show --stat --patch --color=always '{0}'";
        };
      };
    };
  };
}
