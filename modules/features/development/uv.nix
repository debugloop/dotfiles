_: {
  flake.modules.homeManager.uv = {pkgs, ...}: {
    home.packages = [pkgs.uv];
  };
}
