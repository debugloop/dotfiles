_: {
  flake.modules.homeManager.chromedriver = {pkgs, ...}: {
    home.packages = [pkgs.chromedriver];
  };
}
