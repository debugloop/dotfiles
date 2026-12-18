_: let
  packageFor = pkgs:
    pkgs.hcom.overrideAttrs (finalAttrs: old: {
      version = "0.7.31";

      nativeBuildInputs = (old.nativeBuildInputs or []) ++ [pkgs.pkg-config];
      nativeCheckInputs = (old.nativeCheckInputs or []) ++ [pkgs.python3];
      buildInputs = (old.buildInputs or []) ++ [pkgs.aws-lc pkgs.sqlite];

      # The tests require the source directory to be outside the temporary directory.
      preCheck =
        (old.preCheck or "")
        + ''
          export TMPDIR="$(mktemp -d)"
          substituteInPlace tests/bundled_scripts.rs \
            --replace-fail '#!/usr/bin/env bash' '#!${pkgs.bash}/bin/bash'
        '';
      cargoCheckType = "debug";

      patches =
        (old.patches or [])
        ++ [
          ./pi/hcom-close-window-on-exit.patch
          ./pi/hcom-placeholder-subscriptions.patch
          ./pi/hcom-resume-in-terminal.patch
        ];

      src = pkgs.fetchFromGitHub {
        owner = "aannoo";
        repo = "hcom";
        tag = "v${finalAttrs.version}";
        hash = "sha256-l4BMGlNLYOG50fTabG6HpekR3hY6wAIbbikd34ZpIIY=";
      };
      cargoHash = "sha256-L7Cam0t/im/UfmgeedTu+QOHmq4BsaiW5EOhthkNRHw=";
      cargoDeps = pkgs.rustPlatform.fetchCargoVendor {
        inherit (finalAttrs) src;
        name = "hcom-${finalAttrs.version}";
        hash = finalAttrs.cargoHash;
      };
    });
in {
  perSystem = {pkgs, ...}: {
    packages.hcom = packageFor pkgs;
  };

  flake.modules.homeManager.hcom = {
    config,
    lib,
    pkgs,
    ...
  }: let
    cfg = config.dotfiles.hcom;
    package = packageFor pkgs;
    hcomDir = "${config.programs.pi-coding-agent.configDir}/hcom";

    window = pkgs.writeShellScript "pi-hcom-window" ''
      # hcom removes terminal identity from the launch environment. Restore the caller for placement.
      export KITTY_PID="''${HCOM_WINDOW_KITTY_PID:-}"
      placement=(--placement "$1")
      if [[ "$1" == desktop ]]; then
        placement=(--from-desktop)
      elif [[ -n "''${HCOM_WINDOW_HOME:-}" ]]; then
        placement+=(--home-window "$HCOM_WINDOW_HOME")
      fi
      # The launched agent must not place its own launches next to the caller's window.
      unset HCOM_WINDOW_HOME
      # promote-to-window.sh leaves a one-time placement for the agent it resumes.
      override="''${XDG_RUNTIME_DIR:-/run/user/$UID}/hcom-placement/$2"
      if [[ -f "$override" ]]; then
        mapfile -t placement <"$override"
        rm -f -- "$override"
      fi
      exec open-window --name "hcom-$2" --task "hcom $3" --dir "''${4:-$PWD}" \
        "''${placement[@]}" -- ${pkgs.bash}/bin/bash "$5"
    '';

    presetsFile = (pkgs.formats.toml {}).generate "hcom-presets.toml" {
      launch.notes = builtins.readFile ./pi/hcom-notes.md;
      terminal.presets =
        (pkgs.lib.genAttrs [
            "niri-here"
            "niri-above"
            "niri-below"
            "niri-fresh"
            "niri-first"
            "niri-desktop"
          ] (name: {
            open = [
              "${window}"
              (pkgs.lib.removePrefix "niri-" name)
              "{instance_name}"
              "{tool}"
              "{cwd}"
              "{script}"
            ];
            close = ["kitten" "@" "close-window" "--match" "id:{pane_id}"];
            close_on_exit = true;
            binary = "open-window";
            pane_id_env = "KITTY_WINDOW_ID";
          }))
        // pkgs.lib.genAttrs ["kitty" "kitty-tab" "kitty-split"] (_: {pane_id_env = "KITTY_WINDOW_ID";});
    };

    installPresets = pkgs.writeShellScript "pi-hcom-install-presets" ''
      exec ${pkgs.python3.withPackages (ps: [ps.tomlkit])}/bin/python3 \
        ${./pi/install-hcom-presets.py} "$1" ${presetsFile}
    '';

    command = pkgs.writeShellScriptBin "hcom" ''
      inherited_bus="''${HCOM_DIR:-}"
      ${config.dotfiles.pi.profileText}
      if [[ -n "$inherited_bus" && "$inherited_bus" != "$HCOM_DIR" ]]; then
        install_bus="$HCOM_DIR"
        unset "''${!HCOM_@}"
        export HCOM_DIR="$install_bus"
      fi
      # Inside an agent, HCOM_TAG is the tag the agent itself was launched with; hcom would put it on every agent it launches or resumes.
      if [[ -n "''${HCOM_PROCESS_ID:-}" ]]; then
        unset HCOM_TAG
      fi
      launcher="$(command -v pi)"
      if [[ -n "$launcher" ]]; then
        export PI_PROFILE_LAUNCHER="$launcher"
      fi
      export HCOM_TITLE_MODE=combined
      export HCOM_RELAY_ENABLED=0
      export HCOM_BOOTSTRAP_EXCLUDE=rules
      export HCOM_WINDOW_KITTY_PID="''${KITTY_PID:-}"
      export HCOM_TERMINAL=niri-here
      export PATH=${package}/bin:${config.dotfiles.pi.runtime}/bin:"$PATH"
      if [[ "''${1:-}" == focus ]]; then
        set -- run focus "''${@:2}"
      fi
      exec ${package}/bin/hcom "$@"
    '';

    focusUrl = pkgs.writeShellScriptBin "hcom-focus-url" ''
      export PATH=${lib.makeBinPath [command config.programs.kitty.package pkgs.libnotify]}:"$PATH"
      # Serialize link clicks so a second click sees the window opened by the first.
      exec ${pkgs.util-linux}/bin/flock --close "''${XDG_RUNTIME_DIR:?}/hcom-focus-url.lock" \
        ${pkgs.python3}/bin/python3 ${./pi/hcom-focus-url.py} ${./pi/hcom-focus.py} "$@"
    '';

    desktopEntry = pkgs.makeDesktopItem {
      name = "hcom-focus";
      desktopName = "Focus hcom Agent";
      exec = "${focusUrl}/bin/hcom-focus-url %u";
      mimeTypes = ["x-scheme-handler/hcom-focus"];
      noDisplay = true;
    };
  in {
    options.dotfiles.hcom = {
      package = lib.mkOption {
        type = lib.types.package;
        readOnly = true;
        description = "Hcom package used by the Pi runtime.";
      };

      command = lib.mkOption {
        type = lib.types.package;
        readOnly = true;
        description = "Hcom command configured for the local agent state.";
      };

      desktop.enable = lib.mkEnableOption "hcom focus links in Kitty";
    };

    config = lib.mkMerge [
      {
        dotfiles.hcom = {inherit package command;};
        home = {
          packages = [command];
          file."${hcomDir}/scripts/focus.py".source = ./pi/hcom-focus.py;
          activation.hcomTerminals = lib.hm.dag.entryAfter ["writeBoundary"] ''
            run ${installPresets} ${lib.escapeShellArg "${hcomDir}/config.toml"}
          '';
        };
      }

      (lib.mkIf cfg.desktop.enable {
        home.packages = [focusUrl desktopEntry];
        xdg.mimeApps = {
          enable = true;
          defaultApplications."x-scheme-handler/hcom-focus" = "hcom-focus.desktop";
        };
        programs.kitty.settings.url_prefixes = "file ftp ftps gemini git gopher http https irc ircs kitty mailto news sftp ssh hcom-focus";
      })
    ];
  };
}
