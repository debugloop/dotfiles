_: {
  flake.modules.nixos.mise = {config, ...}: {
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      ".local/share/mise"
      ".local/state/mise"
    ];

    services.envfs.enable = true;
    programs.nix-ld.enable = true;
  };

  flake.modules.homeManager.mise = {
    config,
    pkgs,
    ...
  }: {
    # Shims, not shell activation, so a process started outside an interactive shell, such as a
    # user service, gets the versions a checkout pins. Where nothing pins a tool, its shim runs
    # the next one on PATH, and fails when there is none.
    home.sessionPath = ["${config.home.homeDirectory}/.local/share/mise/shims"];
    home.packages = [
      pkgs.mise
    ];
  };
}
