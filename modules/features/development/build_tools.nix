_: {
  flake.modules.nixos.build_tools = {config, ...}: {
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      ".pnpm-store"
      ".cache/pnpm"
      ".config/pnpm"
      ".local/share/pnpm"
      ".local/state/pnpm"
      ".npm"
      ".gradle"
      ".m2"
    ];
  };

  flake.modules.homeManager.build_tools = {pkgs, ...}: {
    home = {
      packages = [pkgs.pnpm pkgs.postgresql];
      sessionVariables.LIBCLANG_PATH = "${pkgs.llvmPackages.libclang.lib}/lib";
    };
  };
}
