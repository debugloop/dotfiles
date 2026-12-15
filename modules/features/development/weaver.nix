_: {
  flake.modules.homeManager.weaver = {pkgs, ...}: {
    home.packages = [pkgs.weaver];
  };
}
