_: {
  flake.modules.nixos.slack = {config, ...}: {
    backup.exclude = ["home/${config.mainUser}/.config/Slack"];
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [".config/Slack"];
  };

  flake.modules.homeManager.slack = {pkgs, ...}: {
    home.packages = [pkgs.slack];
  };
}
