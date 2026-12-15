_: {
  flake.modules.homeManager.starship = {lib, ...}: {
    programs.starship = {
      enable = true;
      settings = {
        format = lib.strings.concatStrings [
          "$hostname"
          "$directory$custom"
          "$nix_shell"
          "$git_branch$git_commit$git_state$git_status"
          "$cmd_duration"
          "$line_break"
          "\${env_var.pi_alt_terminal}$jobs$status$shlvl$character"
        ];
        right_format = "$memory_usage$battery";

        battery = {
          disabled = true;
        };

        custom.persistent = {
          disabled = true;
          when = ''not persistent'';
          format = "[󱙄](bold) ";
        };

        directory = {
          format = "[$path]($style)[$read_only]($read_only_style) ";
          repo_root_format = "[$before_root_path]($before_repo_root_style)[$repo_root]($repo_root_style)[$path]($style)[$read_only]($read_only_style) ";
          truncate_to_repo = false;
          style = "green";
          before_repo_root_style = "green";
          repo_root_style = "bold green";
          read_only = "✖";
        };

        env_var.pi_alt_terminal = {
          variable = "PI_ALT_TERMINAL";
          format = "[π](bold purple) ";
        };

        git_branch = {
          format = "[$symbol$branch(:$remote_branch)]($style)";
          symbol = "󰘬 ";
        };

        git_commit = {
          format = " [󰓼 $hash$tag]($style)";
          style = "purple";
          tag_disabled = false;
          tag_symbol = " 󰓼 ";
        };

        git_state = {
          format = " [$state $progress_current/$progress_total]($style) ";
          rebase = " REBASE";
        };

        git_status = {
          format = "[$conflicted](red)[$modified](blue)[$staged$renamed$deleted](yellow)[$untracked$stashed](bright-black)[$ahead_behind](bold) ";
          ahead = "  $count";
          behind = "  $count";
          diverged = " \${behind_count} $ahead_count";
          conflicted = "  $count";
          deleted = "  $count";
          # worktree_deleted = "  $count";
          # index_deleted = "  $count";
          modified = " 󰦒 $count";
          renamed = " 󰶻 $count";
          staged = " 󰘻 $count";
          stashed = "  $count";
          untracked = " … $count";
        };

        hostname = {
          format = "[$hostname]($style) ";
          style = "none";
          ssh_only = true;
        };

        memory_usage = {
          disabled = false;
          format = "[$symbol$ram]($style) ";
          style = "bold red";
          symbol = "";
        };

        nix_shell = {
          disabled = false;
          impure_msg = "[󱄅](blue)";
          pure_msg = "[󱄅](bold white)";
          unknown_msg = "[󱄅](bold red)";
          format = "$state ";
        };

        status = {
          disabled = false;
          pipestatus = true;
          format = "[$status $common_meaning$signal_name]($style)";
        };

        shlvl = {
          disabled = false;
          format = "[$symbol](green)";
          repeat = true;
          symbol = "❯";
          repeat_offset = 3;
          threshold = 4;
        };
      };
    };
  };
}
