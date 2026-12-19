{inputs, ...}: let
  workspacePluginFor = import ./noctalia/_workspaces.nix;
in {
  perSystem = {
    lib,
    pkgs,
    ...
  }: {
    treefmt.settings.global.excludes = ["modules/features/desktop/noctalia/_gui-settings.toml"];
    checks.noctalia-version =
      pkgs.runCommand "noctalia-version" {
        moduleVersion = lib.fileContents (inputs.noctalia + "/VERSION");
        packageVersion = pkgs.noctalia.version;
      } ''
        if [ "$moduleVersion" != "$packageVersion" ]; then
          echo "Noctalia Home Manager module $moduleVersion differs from nixpkgs $packageVersion. Review the frozen noctalia pin." >&2
          exit 1
        fi
        touch "$out"
      '';
  };

  flake.modules.nixos.noctalia = {config, ...}: {
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      ".config/noctalia"
      ".local/share/noctalia"
      ".local/state/noctalia"
    ];
  };

  flake.modules.homeManager.noctalia = {
    config,
    lib,
    pkgs,
    ...
  }: {
    imports = [
      inputs.noctalia.homeModules.default
      ./noctalia/_keybindings.nix
      ./noctalia/_settings.nix
    ];

    services.awww.enable = lib.mkForce false;

    wayland.windowManager.niri.settings._children = [
      {
        layer-rule = {
          match._props.namespace = "^noctalia-backdrop$";
          place-within-backdrop = true;
        };
      }
    ];

    xdg.dataFile."noctalia/plugins/workspaces".source = workspacePluginFor {inherit pkgs;};

    programs.noctalia = {
      enable = true;
      package = pkgs.noctalia;
      systemd.enable = true;
      settings = {
        plugins.enabled = ["debugloop/workspaces"];
        widget.workspaces.type = "debugloop/workspaces:list";
        wallpaper = {
          enabled = true;
          default.path = config.wallpaper.path;
        };
        backdrop.enabled = config.wallpaper.backdrop;
        notification.enable_daemon = true;
        osd.enabled = true;
        shell = {
          clipboard_enabled = true;
          clipboard_auto_paste = "off";
        };
        lockscreen = {
          enabled = true;
          lock_before_suspend = true;
        };
        idle = {
          pre_action_fade_seconds = 0;
          behavior = {
            lock = {
              enabled = true;
              timeout = 300;
              action = "lock";
            };
            screen-off = {
              enabled = true;
              timeout = 360;
              locked_timeout = 60;
              action = "screen_off";
              resume_command = "${lib.getExe' pkgs.systemd "systemctl"} --user kill --signal=HUP kanshi.service";
            };
          };
        };
      };
    };
  };
}
