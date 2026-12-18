{inputs, ...}: {
  imports = [
    inputs.flake-parts.flakeModules.modules
  ];

  flake = {
    lib = {
      importTree = import ../../lib/import-tree.nix;
      inputs = builtins.removeAttrs inputs ["self"];
    };
    flakeModules = {
      formatting = import ./_formatting.nix;
      devShell = import ./devshell.nix;
    };
  };

  systems = ["x86_64-linux"];

  # treefmt and git-hooks also contribute checks by default.
  perSystem = {
    lib,
    pkgs,
    ...
  }: {
    checks = lib.mkForce {
      pi-extensions = pkgs.runCommand "pi-extension-tests" {nativeBuildInputs = [pkgs.nodejs pkgs.jq];} ''
        export HOME="$TMPDIR"
        export PI_PACKAGE_ROOT=${pkgs.pi-coding-agent}/lib/node_modules/pi-monorepo
        cd ${../features/development/pi/_config}/extensions
        node --import ./questionnaire/tests/host-modules.mjs --test \
          exit/tests/exit.test.mjs questionnaire/tests/questionnaire.mjs hcom-session-name/tests/hcom-session-name.test.mjs \
          pin-table/tests/pin-table.test.mjs supervisor-board/tests/board.test.mjs pinned-prompt/tests/prompt.test.mjs status-bar/tests/usage.mjs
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
