{
  self,
  inputs,
  ...
}: {
  flake = {
    diskoConfigurations.delos = import ./_disko.nix {
      pkgs = inputs.nixpkgs.legacyPackages.x86_64-linux;
    };

    nixosConfigurations.delos = inputs.nixpkgs.lib.nixosSystem {
      specialArgs = {
        inherit inputs;
      };
      modules = [self.modules.nixos.delos];
    };

    modules.nixos.delos = {
      config,
      inputs,
      ...
    }: let
      diffbanditCheckout = "${config.users.users.${config.mainUser}.home}/code/diffbandit.nvim";
    in {
      imports =
        (with inputs.self.modules.nixos; [
          profile_base
          profile_client
          profile_development
          build_tools
          mise
          tailscale
          hister_client
          niri_firefox_router
          nvidia
          usb_c_power_recovery
        ])
        ++ [
          ./_hardware-configuration.nix
          inputs.disko.nixosModules.disko
        ];

      networking.hostName = "delos";

      services.usb-c-power-recovery = {
        monitorSerialSha256 = "e3c6ed55af67dd7a151ec91d2b3298ea24c743aeb98241e235552c45bdcf9654";
        usbHostController = "0000:00:14.0";
        usbPortMap = {
          port0 = 5;
          port1 = 1;
        };
      };

      age.rekey.hostPubkey = ../../../keys/hosts/delos.pub;

      disko.devices = inputs.self.diskoConfigurations.delos.disko.devices;
      boot.initrd.systemd.fido2.enable = true;
      boot.initrd.luks.devices.crypt.crypttabExtraOpts = [
        "fido2-device=auto"
        "token-timeout=5s"
      ];

      # TODO: Assign a dedicated StorageBox account before enabling backups.
      backup.enable = false;

      home-manager.users.${config.mainUser} = {
        imports = with inputs.self.modules.homeManager; [
          build_tools
          bun
          mise
          uv
        ];

        dotfiles.nvim = {inherit diffbanditCheckout;};
        home.stateVersion = "26.11";
        services.voxtype.settings.whisper = {
          model = "large-v3-turbo";
          gpu_device = 1;
          flash_attention = true;
        };
      };

      # The swap file stays inside LUKS. Hibernation is not configured.
      swapDevices = [
        {
          device = "/nix/swapfile";
          size = 32 * 1024;
        }
      ];

      system.stateVersion = "26.11";
    };
  };
}
