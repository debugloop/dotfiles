_: {
  flake.modules.nixos.aws = {config, ...}: {
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      {
        directory = ".aws";
        mode = "0700";
      }
    ];
  };

  flake.modules.homeManager.aws = {pkgs, ...}: {
    home.packages = [pkgs.awscli2 pkgs.ssm-session-manager-plugin];
  };
}
