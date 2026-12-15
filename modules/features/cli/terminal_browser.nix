{inputs, ...}: {
  perSystem = {pkgs, ...}: {
    packages.terminal-browser = pkgs.callPackage ./terminal_browser/_package.nix {};
  };

  flake.modules.nixos.terminal_browser = {
    config,
    pkgs,
    ...
  }: {
    environment.systemPackages = [inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.terminal-browser];

    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      ".config/terminal-browser"
      ".local/share/terminal-browser"
      ".local/state/terminal-browser"
    ];
  };
}
