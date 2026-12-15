_: {
  flake.modules.homeManager.bun = {pkgs, ...}: {
    home.packages = [pkgs.bun];
  };
}
