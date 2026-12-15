{
  config,
  lib,
  pkgs,
  ...
}: let
  snapshot = ./_gui-settings.toml;
  stateHome = lib.findFirst (path: path != "") config.xdg.stateHome [
    (config.home.sessionVariables.NOCTALIA_STATE_HOME or "")
    (config.home.sessionVariables.XDG_STATE_HOME or "")
  ];
  stateFile = "${stateHome}/noctalia/settings.toml";
  checkoutFile = "${config.dotfiles.root}/modules/features/desktop/noctalia/_gui-settings.toml";
  command = mode: source: destination:
    lib.escapeShellArgs [
      (lib.getExe pkgs.python3)
      "${./_settings_sync.py}"
      mode
      source
      destination
    ];
  capture = pkgs.writeShellScriptBin "noctalia-settings-capture" ''
    exec ${command "snapshot" stateFile checkoutFile}
  '';
in
  assert builtins.isAttrs (builtins.fromTOML (builtins.readFile snapshot)); {
    home.packages = [capture];

    home.activation.noctaliaSettingsRestore = lib.hm.dag.entryBetween ["reloadSystemd"] ["writeBoundary"] ''
      run ${command "restore" "${snapshot}" stateFile}
    '';

    systemd.user.services = {
      noctalia.Service.Environment = ["NOCTALIA_STATE_HOME=${stateHome}"];
      noctalia-settings-sync = {
        Unit = {
          Description = "Copy Noctalia GUI overrides to the dotfiles checkout";
          After = [config.wayland.systemd.target "noctalia.service"];
          PartOf = [config.wayland.systemd.target];
          StartLimitIntervalSec = 0;
        };
        Service = {
          Type = "oneshot";
          ExecStart = lib.getExe capture;
          UMask = "0077";
        };
        Install.WantedBy = [config.wayland.systemd.target];
      };
    };

    systemd.user.paths.noctalia-settings-sync = {
      Unit = {
        Description = "Watch Noctalia GUI overrides";
        PartOf = [config.wayland.systemd.target];
      };
      Path = {
        PathChanged = stateFile;
        Unit = "noctalia-settings-sync.service";
      };
      Install.WantedBy = [config.wayland.systemd.target];
    };
  }
