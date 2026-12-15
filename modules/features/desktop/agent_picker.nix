{inputs, ...}: let
  packageFor = pkgs: let
    icons = pkgs.writeText "agent-picker-icons.json" (builtins.toJSON (
      builtins.mapAttrs (_: icon: icon.text) (import ./_workspace_icons.nix)
    ));
  in
    pkgs.writeShellApplication {
      name = "agent-picker";
      runtimeInputs = [pkgs.python3 inputs.noctalia.packages.${pkgs.stdenv.hostPlatform.system}.default];
      text = ''
        export AGENT_PICKER_ICONS=${icons}
        exec python3 ${./agent_picker/agent_picker.py} "$@"
      '';
    };
in {
  perSystem = {pkgs, ...}: {
    packages.agent-picker = packageFor pkgs;
  };

  flake.modules.homeManager.agent_picker = {
    pkgs,
    lib,
    ...
  }: let
    package = packageFor pkgs;
  in {
    home.packages = [package];
    wayland.windowManager.niri.settings.binds."Mod+A" = {
      _props.repeat = false;
      spawn = ["${lib.getExe package}"];
    };
  };
}
