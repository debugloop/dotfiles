_: {
  flake.modules.nixos.fish = {config, ...}: {
    programs.fish.enable = true;
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      ".local/share/fish"
    ];
  };

  flake.modules.homeManager.fish = {
    config,
    pkgs,
    ...
  }: let
    claudePreview = pkgs.writeText "claude-session-preview.jq" ''
      select(.message? != null) | .message |
      "[\(.role)]",
      (.content | if type == "string" then .
        elif type == "array" then .[] |
          if .type == "text" then .text else tojson end
        else empty end),
      ""
    '';
  in {
    programs.fish = {
      enable = true;
      interactiveShellInit = ''
        set -g fish_color_normal ${config.colors.foreground}
        set -g fish_color_command ${config.colors.cyan}
        set -g fish_color_keyword ${config.colors.bright-purple}
        set -g fish_color_quote ${config.colors.yellow}
        set -g fish_color_redirection ${config.colors.foreground}
        set -g fish_color_end ${config.colors.bright-red}
        set -g fish_color_error ${config.colors.red}
        set -g fish_color_param ${config.colors.purple}
        set -g fish_color_comment ${config.colors.bright-black}
        set -g fish_color_selection --background=${config.colors.blue}
        set -g fish_color_search_match --background=${config.colors.blue}
        set -g fish_color_operator ${config.colors.green}
        set -g fish_color_escape ${config.colors.bright-purple}
        set -g fish_color_autosuggestion ${config.colors.bright-black}
        set -g fish_pager_color_progress ${config.colors.bright-black}
        set -g fish_pager_color_prefix ${config.colors.cyan}
        set -g fish_pager_color_completion ${config.colors.foreground}
        set -g fish_pager_color_description ${config.colors.bright-black}

        set fish_greeting ""

        set fish_vi_force_cursor 1
        set fish_cursor_default block
        set fish_cursor_insert line
        set fish_cursor_visual block

        # connect to gnome-keyring in graphical terminals
        if test -n "$WAYLAND_DISPLAY"
          for env_var in (gnome-keyring-daemon --start 2>/dev/null);
            set -x (echo $env_var | string split "=")
          end
        end
      '';
      shellAbbrs = {
        g = "git";
        h = "history --show-time='%F %T ' search";
        e = "vim";
        v = "vim";
        d = "dlv --headless -l 'localhost:2345' debug";
      };
      functions = {
        cr = {
          description = "Search Claude sessions and resume the selected session";
          body = ''
            set -lx CR_PROJECTS "$HOME/.claude/projects"
            if set -q CLAUDE_CONFIG_DIR; and test -n "$CLAUDE_CONFIG_DIR"
              set CR_PROJECTS "$CLAUDE_CONFIG_DIR/projects"
            end
            if not test -d "$CR_PROJECTS"
              printf 'cr: No session directory at %s\n' "$CR_PROJECTS" >&2
              return 1
            end

            set -l search '${pkgs.ripgrep}/bin/rg --hidden --no-ignore --files-with-matches --ignore-case --fixed-strings --glob "*.jsonl" --glob "!**/subagents/**" --glob "!agent-*.jsonl" -- {q} "$CR_PROJECTS" || true'
            set -l selected (${pkgs.fzf}/bin/fzf \
              --with-shell='${pkgs.runtimeShell} -c' \
              --disabled --no-multi --layout=reverse \
              --prompt='Session contents> ' \
              --header='Enter: resume | Esc: cancel | Ctrl-/: toggle preview' \
              --query=(string join ' ' -- $argv) \
              --delimiter=/ --with-nth=-2.. \
              --bind="start:reload($search),change:reload($search)" \
              --bind='ctrl-/:toggle-preview' \
              --preview='${pkgs.jq}/bin/jq -r -f ${claudePreview} -- {}' \
              --preview-window='right,65%,wrap' </dev/null)
            or return
            test -n "$selected"; or return

            set -l session_id (path basename -- "$selected" | string replace --regex '\.jsonl$' "")
            set -l cwd (${pkgs.jq}/bin/jq -nr 'first(inputs | .cwd? | select(type == "string" and length > 0)) // empty' -- "$selected")
            if test -z "$cwd"; or not test -d "$cwd"
              printf 'cr: Session directory does not exist: %s\n' "$cwd" >&2
              return 1
            end
            command ${pkgs.coreutils}/bin/env --chdir="$cwd" claude --resume "$session_id"
          '';
        };
        fish_title = {
          body = ''
            set -q argv[1]; or set argv fish
            echo (fish_prompt_pwd_dir_length=0 prompt_pwd): $argv;
          '';
        };
        persistent = {
          body = ''
            test (findmnt -JT (pwd) | jq -r '.filesystems[0].fstype') = "xfs"
          '';
        };
        asname = {
          body = ''
            dig +short AS$argv.asn.cymru.com txt
          '';
        };
        asn = {
          body = ''
            switch $argv
              case "*.*"
                set six ""
              case '*:*'
                set six "6"
            end
            set out (host $argv | sed -r "s/(Host )?(.*)\.i.*/\2.origin$six.asn.cymru.com/" | xargs -l dig +short txt)
            set asn (echo $out | read | sed -r 's/"([0-9]+) .*/\1/')
            for line in $out
              echo $line
            end
            asname $asn
          '';
        };
        fzf_file_widget = {
          body = ''
            set -l result (fd --type f | fzf --reverse --scheme=path --multi --height=40% --min-height=20+)
            and commandline -it -- (string join ' ' (string escape -- $result))
            commandline -f repaint
          '';
        };
        fzf_cd_widget = {
          body = ''
            set -l result (fd --type d | fzf --reverse --scheme=path --height=40% --min-height=20+)
            and cd -- $result
            commandline -f repaint
          '';
        };
        fzf_rg_widget = {
          body = ''
            set -l result (rg --color=always --line-number --no-heading "" 2>/dev/null | fzf --ansi --delimiter : --reverse --multi --height=60% --min-height=20+ --preview 'bat --style=numbers --color=always --highlight-line {2} {1}' --preview-window 'down,+{2}+3/3' | cut -d: -f1 | sort -u)
            and commandline -it -- (string join ' ' (string escape -- $result))
            commandline -f repaint
          '';
        };
        fzf_git_commit_widget = {
          body = ''
            set -l result (git log --oneline --color=always 2>/dev/null | fzf --ansi --reverse --height=40% --min-height=20+ | string match -r '^[0-9a-f]+')
            and commandline -it -- $result
            commandline -f repaint
          '';
        };
        fzf_fg_widget = {
          body = ''
            set -l job_count (count (jobs -p))
            if test $job_count -eq 0
              return
            else if test $job_count -eq 1
              fg
            else
              set -l selected (jobs | tail -n +2 | fzf --reverse --height=40% --min-height=10+ | string split -f1 ' ')
              if test -n "$selected"
                fg %$selected
              end
            end
            commandline -f repaint
          '';
        };
        fzf_history_widget = {
          body = ''
            set -l command_line (commandline)
            set -l current_line (commandline -L)
            set -l total_lines (count $command_line)
            set -l fzf_query $command_line[$current_line]

            test -z "$fish_private_mode"; and builtin history merge

            if set -l result (builtin history -z --color=always --show-time="%F %a %T%t" | fzf \
                --read0 \
                --print0 \
                --ansi \
                --scheme=history \
                --height=100% \
                --layout=reverse \
                --no-wrap \
                --no-multi-line \
                --delimiter=(printf '\t') \
                --with-nth=1,2.. \
                --nth=2.. \
                --accept-nth=2.. \
                --bind='ctrl-r:toggle-sort' \
                --bind='ctrl-/:toggle-preview+toggle-multi-line' \
                --preview-window=down,45%,wrap,border-top \
                --preview='printf "%s\n" {2..} | bat --language fish --color=always --style=plain' \
                --query="$fzf_query" | string split0)
              if test "$total_lines" -eq 1
                commandline -- $result
              else
                set -l before (math $current_line - 1)
                set -l after (math $current_line + 1)
                commandline -- $command_line[1..$before] $result
                commandline -a -- "" $command_line[$after..-1]
              end
            end

            commandline -f repaint
          '';
        };
        fish_user_key_bindings = {
          body = ''
            fish_hybrid_key_bindings
            fzf_key_bindings
            bind --preset --erase \ee
            bind --preset --erase -M insert \ee
            bind --preset --erase \ev
            bind --preset --erase -M insert \ev
            bind \cg edit_command_buffer
            bind -M insert \cg edit_command_buffer
            bind \cr fzf_history_widget
            bind -M insert \cr fzf_history_widget
            bind \cz fzf_fg_widget
            bind -M insert \cz fzf_fg_widget
            bind \et fzf_file_widget
            bind -M insert \et fzf_file_widget
            bind \ed fzf_cd_widget
            bind -M insert \ed fzf_cd_widget
            bind \eg fzf_git_commit_widget
            bind -M insert \eg fzf_git_commit_widget
            bind \ef fzf_rg_widget
            bind -M insert \ef fzf_rg_widget
          '';
        };
        down-or-search = {
          body = ''
            if commandline --search-mode
              commandline -f history-search-forward
              return
            end

            if commandline --paging-mode
              commandline -f down-line
              return
            end

            set -l lineno (commandline -L)
            set -l line_count (count (commandline))

            switch $lineno
              case $line_count
                commandline -f history-search-forward or complete

              case '*'
                commandline -f down-line
            end
          '';
        };
      };
      shellAliases = {
        ag = "rg";
        bc = "bc -l";
        cat = "bat";
        cd = "z";
        cdi = "zi";
        cloc = "tokei";
        dstat = "dool --color16";
        debug_attachable = "sudo sysctl -w kernel.yama.ptrace_scope=0";
        kloc = "kubectl --context=local";
        tcurl = "curl -s -o /dev/null -w 'time_namelookup: %{time_namelookup}\ntime_connect: %{time_connect}\ntime_appconnect: %{time_appconnect}\ntime_pretransfer: %{time_pretransfer}\ntime_redirect: %{time_redirect}\ntime_starttransfer: %{time_starttransfer}\ntime_total: %{time_total}\n'";
        dmesg = "dmesg -T";
        docker-ip = "docker inspect --format '{{ .NetworkSettings.IPAddress }}'";
        ip = "ip -c";
        sloc = "tokei";
        s = "kitten ssh";
        vs = "vim (git f)";
        vimdiff = "nvim -d";
      };
    };
  };
}
