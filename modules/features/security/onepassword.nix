let
  packageFor = pkgs:
    pkgs.writeShellApplication {
      name = "onepassword-picker";
      runtimeInputs = [pkgs.python3 pkgs.fuzzel pkgs.wl-clipboard pkgs.libnotify];
      text = ''
        exec python3 ${./onepassword/picker.py} "$@"
      '';
    };
in {
  perSystem = {pkgs, ...}: {
    packages.onepassword-picker = packageFor pkgs;
  };

  flake.modules.nixos.onepassword = {config, ...}: {
    programs = {
      _1password.enable = true;
      _1password-gui = {
        enable = true;
        polkitPolicyOwners = [config.mainUser];
      };
    };
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      {
        directory = ".config/1Password";
        mode = "0700";
      }
      {
        directory = ".config/op";
        mode = "0700";
      }
    ];
  };

  flake.modules.homeManager.onepassword = {
    lib,
    pkgs,
    ...
  }: let
    package = packageFor pkgs;
  in {
    home.packages = [package];
    wayland.windowManager.niri.settings.binds."Mod+Ctrl+P" = {
      _props.repeat = false;
      spawn = ["${lib.getExe package}"];
    };
  };
}
