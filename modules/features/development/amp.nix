_: {
  flake.modules.nixos.amp = {config, ...}: {
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      {
        directory = ".config/amp";
        mode = "0700";
      }
      {
        directory = ".local/share/amp";
        mode = "0700";
      }
    ];
  };

  flake.modules.homeManager.amp = {pkgs, ...}: {
    home.packages = [pkgs.amp-cli];
  };
}
