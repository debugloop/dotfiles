_: {
  flake.modules.nixos.bluetooth = {
    hardware.bluetooth = {
      enable = true;
      powerOnBoot = true;
    };

    environment.persistence."/nix/persist".directories = [
      "/var/lib/bluetooth"
    ];
  };
}
