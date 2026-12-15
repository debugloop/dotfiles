{inputs, ...}: {
  flake.modules.homeManager.pi = {
    config,
    lib,
    pkgs,
    ...
  }: let
    cfg = config.dotfiles.pi;
    configDir = config.programs.pi-coding-agent.configDir;
    sharedRoot = "${config.dotfiles.root}/modules/features/development/pi/_config";
    hasOverlay = cfg.overlayRoot != null;
    # An overlay replaces the editable root and adds its launch environment.
    configRoot =
      if hasOverlay
      then cfg.overlayRoot
      else sharedRoot;
    packages =
      (import ./_pi-packages.nix {inherit inputs pkgs;})
      // {
        claudeCode = pkgs.applyPatches {
          name = "pi-claude-code";
          src = inputs.pi-claude-code;
          # TODO: drop once https://github.com/earendil-works/pi-claude-code/pull/76 is merged.
          patches = [./pi/patches/pi-claude-code-cache-breakpoints.patch];
        };
        sharedAgents = ./pi/optional-extensions/shared-agents;
        claudeWeb = ./pi/optional-extensions/claude-web;
      };
    profileText = ''
      export PI_SHARED_CONFIG_ROOT=${lib.escapeShellArg sharedRoot}
      export PATH=${lib.makeBinPath (with pkgs; [nodejs bash python3 jq perl git coreutils gnugrep gawk mermaid-cli])}:"$PATH"
      export PI_CONFIG_ROOT=${lib.escapeShellArg configRoot}
      export PI_CODING_AGENT_DIR=${lib.escapeShellArg configDir}
      ${
        if hasOverlay
        then cfg.overlayProfileText
        else ''
          unset PI_CLAUDE_CODE_COMMAND PI_CLAUDE_CODE_CONFIG_DIR PI_CLAUDE_CODE_ALLOW_USAGE_CREDITS
        ''
      }
      export HCOM_DIR="$PI_CODING_AGENT_DIR/hcom"
    '';
    runtime = pkgs.writeShellScriptBin "pi" ''
      directory="$(dirname "$0")"
      path=":$PATH:"
      for directory in "$directory" ${config.dotfiles.hcom.package}/bin; do
        while [[ "$path" == *":$directory:"* ]]; do
          path="''${path//:$directory:/:}"
        done
      done
      path="''${path#:}"
      export PATH="''${path%:}"
      inherited_agent_dir=""
      if [[ -z "''${HCOM_LAUNCHED:-}" ]]; then
        inherited_agent_dir="''${PI_CODING_AGENT_DIR:-}"
      fi
      ${profileText}
      if [[ -n "$inherited_agent_dir" ]]; then
        export PI_CODING_AGENT_DIR="$inherited_agent_dir"
        export HCOM_DIR="$inherited_agent_dir/hcom"
      fi
      mkdir -p "$PI_CODING_AGENT_DIR"
      exec ${config.programs.pi-coding-agent.package}/bin/pi "$@"
    '';
    launcher = pkgs.writeShellScriptBin "pi" ''
      if [[ -n "''${HCOM_LAUNCHED:-}" ]]; then
        unset PI_CODING_AGENT_DIR
      fi
      export PI_PROFILE_LAUNCHER="$0"
      ${lib.replaceStrings
        ["@pi@" "@hcom@"]
        ["${runtime}/bin/pi" "${config.dotfiles.hcom.command}/bin/hcom"]
        (builtins.readFile ./pi/launcher.sh)}
    '';
    checkoutLink = config.lib.file.mkOutOfStoreSymlink;
  in {
    imports = [inputs.self.modules.homeManager.hcom];

    options.dotfiles.pi = {
      overlayRoot = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Absolute path to the editable Pi overlay.";
      };
      overlayProfileText = lib.mkOption {
        type = lib.types.lines;
        default = "";
        description = "Additional environment setup for a Pi overlay.";
      };
      profileText = lib.mkOption {
        type = lib.types.lines;
        readOnly = true;
        description = "Sets the runtime and source paths for Pi and hcom.";
      };
      packages = lib.mkOption {
        type = lib.types.attrs;
        readOnly = true;
        description = "Shared Pi packages for optional overlays.";
      };
      runtime = lib.mkOption {
        type = lib.types.package;
        readOnly = true;
        description = "Pi runtime used by hcom and jobs.";
      };
    };
    config = {
      dotfiles.pi = {inherit packages profileText runtime;};
      home = {
        packages = [(lib.hiPrio launcher)];
        activation.piSettingsMigration = lib.hm.dag.entryBetween ["linkGeneration"] ["writeBoundary"] ''
          settings=${lib.escapeShellArg "${configDir}/settings.json"}
          if [ -f "$settings" ] && [ ! -L "$settings" ]; then
            run mv --backup=numbered -T "$settings" "$settings.pre-live-config"
          fi
        '';
        file = {
          "${configDir}/shared-config".source = checkoutLink sharedRoot;
          "${configDir}/settings.json" = {
            source = checkoutLink "${configRoot}/settings.json";
            force = true;
          };
          "${configDir}/AGENTS.md".source = checkoutLink "${configRoot}/AGENTS.md";
          "${configDir}/APPEND_SYSTEM.md".source = checkoutLink "${sharedRoot}/APPEND_SYSTEM.md";
          "${configDir}/keybindings.json".source = checkoutLink "${sharedRoot}/keybindings.json";
          "${configDir}/packages/compound-engineering".source = packages.compoundEngineering;
          # The subagent settings menu writes global defaults when the file is writable.
          "${configDir}/subagents.json".source = ./pi/_config/subagents.json;
          "documents/notes/.compound-engineering/config.yaml".source = ./pi/compound-engineering/config.yaml;
        };
      };
    };
  };
  perSystem = {pkgs, ...}: let
    shared = import ./_pi-packages.nix {inherit inputs pkgs;};
  in {
    packages = {
      compound-engineering = shared.compoundEngineering;
    };
  };
}
