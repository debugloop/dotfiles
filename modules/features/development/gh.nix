_: {
  flake.modules.nixos.gh = {config, ...}: {
    # `gh auth login` stores the token in the Gnome keyring. The desktop module
    # persists the keyring. It stores the account metadata and settings here.
    environment.persistence."/nix/persist".users.${config.mainUser} = {
      files = [
        ".config/gh/config.yml"
        ".config/gh/hosts.yml"
      ];
    };
  };

  flake.modules.homeManager.gh = {pkgs, ...}: {
    # The gh module generates a read-only config.yml. Disable that file so gh
    # can update the persisted copy.
    xdg.configFile."gh/config.yml".enable = false;

    programs.gh = {
      enable = true;
      extensions = [
        pkgs.gh-stack
      ];
    };
  };
}
