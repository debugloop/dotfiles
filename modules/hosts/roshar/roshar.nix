{
  self,
  inputs,
  ...
}: {
  flake = {
    sshForwardAgentHosts = ["roshar"];

    diskoConfigurations.roshar = {
      disko.devices = {
        disk.main = {
          type = "disk";
          device = "/dev/sda";
          content = {
            type = "gpt";
            partitions = {
              boot = {
                size = "1M";
                type = "EF02";
                priority = 1;
              };
              ESP = {
                size = "512M";
                type = "EF00";
                content = {
                  type = "filesystem";
                  format = "vfat";
                  mountpoint = "/boot";
                };
              };
              root = {
                size = "100%";
                content = {
                  type = "filesystem";
                  format = "xfs";
                  mountpoint = "/nix";
                };
              };
            };
          };
        };
      };
    };

    nixosConfigurations.roshar = inputs.nixpkgs.lib.nixosSystem {
      specialArgs = {
        inherit inputs;
        authKeysDir = inputs.self + "/keys/auth";
      };
      modules = [self.modules.nixos.roshar];
    };

    modules.nixos.roshar = {
      inputs,
      modulesPath,
      ...
    }: {
      imports =
        (with inputs.self.modules.nixos; [
          profile_base
          profile_server
          tailscale_personal
          hetzner
          caddy
          grafana
          hister_personal
          jellyfin
          matrix
          miniflux
          prometheus
          rqbit
          storagebox_mount
        ])
        ++ [
          (modulesPath + "/installer/scan/not-detected.nix")
          (modulesPath + "/profiles/qemu-guest.nix")
          inputs.disko.nixosModules.disko
        ];

      disko.devices = inputs.self.diskoConfigurations.roshar.disko.devices;

      age.rekey.hostPubkey = ../../../keys/hosts/roshar.pub;

      nixpkgs.hostPlatform = "x86_64-linux";
      hardware.enableRedistributableFirmware = false;

      networking = {
        hostName = "roshar";
        domain = "bugpara.de";
        useDHCP = false;
      };
      backup = {
        enable = true;
        storagebox = import ../../features/storage/storagebox/_roshar.nix;
      };

      hetzner = {
        enable = true;
        serverType = "cx23";
        location = "nbg1";
        image = "debian-12";
        sshKeyNames = ["simmons"];
      };

      services = {
        openssh.enable = true;
        cloud-init = {
          enable = true;
          network.enable = true;
        };
      };
      storagebox_mount.enable = true;
      systemd.services = let
        media = {
          bindsTo = ["storagebox-media.service"];
          after = ["storagebox-media.service"];
          wantedBy = ["storagebox-media.service"];
        };
      in {
        rqbit = media;
        jellyfin = media;
      };

      system.stateVersion = "24.11";
    };
  };
}
