let
  packageFor = pkgs:
    pkgs.writeShellApplication {
      name = "usb-c-power-recover";
      runtimeInputs = [pkgs.python3 pkgs.systemd];
      text = ''
        if [[ "''${1:-}" == --help || "''${1:-}" == -h ]]; then
          exec python3 ${./usb_c_power_recovery}/recover.py "$@"
        fi
        if [[ "$EUID" != 0 ]]; then
          echo "Run: sudo usb-c-power-recover" >&2
          exit 2
        fi
        exec systemd-inhibit \
          --what=handle-lid-switch:sleep --mode=block \
          --who=usb-c-power-recover --why="USB-C power recovery" \
          python3 ${./usb_c_power_recovery}/recover.py "$@"
      '';
    };
in {
  perSystem = {pkgs, ...}: {
    packages.usb-c-power-recover = packageFor pkgs;
  };

  flake.modules.nixos.usb_c_power_recovery = {
    config,
    lib,
    pkgs,
    ...
  }: let
    cfg = config.services.usb-c-power-recovery;
    package = packageFor pkgs;
  in {
    options.services.usb-c-power-recovery = {
      monitorSerialSha256 = lib.mkOption {
        type = lib.types.strMatching "[0-9a-f]{64}";
        description = "SHA-256 of the monitor's USB serial number.";
      };
      usbHostController = lib.mkOption {
        type = lib.types.str;
        description = "PCI address of the USB controller that connects the monitor.";
      };
      usbPortMap = lib.mkOption {
        type = lib.types.attrsOf lib.types.ints.positive;
        description = "USB root-port numbers for the supported UCSI ports.";
      };
    };

    config = {
      assertions = [
        {
          assertion =
            cfg.usbPortMap
            != {}
            && lib.all (name: builtins.elem name ["port0" "port1"]) (builtins.attrNames cfg.usbPortMap)
            && builtins.length (lib.unique (builtins.attrValues cfg.usbPortMap)) == builtins.length (builtins.attrValues cfg.usbPortMap);
          message = "USB-C recovery requires unique USB port mappings for port0 or port1.";
        }
      ];
      environment.systemPackages = [package];
      environment.etc."usb-c-power-recover.json".text = builtins.toJSON {
        inherit (cfg) monitorSerialSha256 usbHostController usbPortMap;
      };

      systemd.services.usb-c-power-recover = {
        description = "Check and recover LG monitor USB-C power";
        wants = ["systemd-logind.service" "sys-kernel-debug.mount"];
        after = ["systemd-udevd.service" "systemd-logind.service" "sys-kernel-debug.mount"];
        serviceConfig = {
          Type = "oneshot";
          ExecStart = lib.getExe package;
          TimeoutStartSec = "45s";
          RuntimeDirectory = "usb-c-power-recover";
          RuntimeDirectoryMode = "0700";
          RuntimeDirectoryPreserve = "yes";
          UMask = "0077";
          NoNewPrivileges = true;
          ProtectSystem = "strict";
          ProtectHome = true;
          ProtectKernelTunables = true;
          ProtectKernelModules = true;
          ReadWritePaths = ["-/sys/kernel/debug/usb/ucsi/USBC000:00/command"];
          PrivateTmp = true;
          RestrictAddressFamilies = ["AF_UNIX"];
        };
      };

      systemd.timers.usb-c-power-recover = {
        description = "Check LG monitor USB-C power every five minutes";
        wantedBy = ["timers.target"];
        timerConfig = {
          OnBootSec = "30s";
          OnUnitInactiveSec = "5min";
          AccuracySec = "10s";
        };
      };

      powerManagement.resumeCommands = lib.mkAfter ''
        ${pkgs.systemd}/bin/systemctl --no-block start usb-c-power-recover.service
      '';
    };
  };
}
