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

  perSystem = {pkgs, ...}: {
    checks = {
      hcom-placement = pkgs.runCommand "hcom-placement-tests" {nativeBuildInputs = [pkgs.jq];} ''
        cd ${../features/desktop/hcom_desktop}
        bash test-placement.sh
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
