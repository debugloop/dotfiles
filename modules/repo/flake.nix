{inputs, ...}: {
  imports = [
    inputs.flake-parts.flakeModules.modules
    inputs.flake-file.flakeModules.default
    inputs.flake-file.flakeModules.auto-follow
  ];

  flake.lib.importTree = import ../../lib/import-tree.nix;
  flake.flakeModules = {
    formatting = import ./_formatting.nix;
    devShell = import ./devshell.nix;
  };

  systems = ["x86_64-linux"];

  flake-file = {
    description = "debugloop/dotfiles";
    formatter = pkgs: pkgs.alejandra;
    outputs = ''
      inputs:
        inputs.flake-parts.lib.mkFlake { inherit inputs; } {
          imports = import ./lib/import-tree.nix ./modules;
        }
    '';
    inputs = {
      nixpkgs.url = "github:nixos/nixpkgs/nixos-unstable";
      flake-parts = {
        url = "github:hercules-ci/flake-parts";
        inputs.nixpkgs-lib.follows = "nixpkgs";
      };
      flake-file.url = "github:denful/flake-file";
    };
  };

  # flake-file, treefmt and git-hooks also contribute checks by default.
  perSystem = {
    lib,
    pkgs,
    ...
  }: {
    checks = lib.mkForce {
      pi-extensions = pkgs.runCommand "pi-extension-tests" {nativeBuildInputs = [pkgs.nodejs pkgs.jq pkgs.python3];} ''
        export HOME="$TMPDIR"
        cp ${../features/development/pi/settings.py} settings.py
        cp ${../features/development/pi/test-settings.py} test-settings.py
        python3 test-settings.py
        export PI_PACKAGE_ROOT=${pkgs.pi-coding-agent}/lib/node_modules/pi-monorepo
        cd ${../features/development/pi/_config}/extensions
        node --import ./questionnaire/tests/host-modules.mjs --test \
          exit/tests/exit.test.mjs questionnaire/tests/questionnaire.mjs \
          supervisor-board/tests/board.test.mjs pinned-prompt/tests/prompt.test.mjs
        cd ${../features/development/pi/optional-extensions}
        node --test shared-agents/tests/shared-agents.test.mjs
        touch "$out"
      '';
      open-window =
        pkgs.runCommand "open-window-tests" {
          nativeBuildInputs = with pkgs; [python3 jq util-linux];
        } ''
          cd ${../features/desktop/open_window}
          python3 test_open_window.py open-window.sh
          touch "$out"
        '';
    };
  };
}
