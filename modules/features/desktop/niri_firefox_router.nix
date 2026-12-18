_: {
  flake.modules.nixos.niri_firefox_router = {
    config,
    inputs,
    ...
  }: {
    home-manager.users.${config.mainUser}.imports = [inputs.self.modules.homeManager.niri_firefox_router];
  };

  flake.modules.homeManager.niri_firefox_router = {inputs, ...}: {
    imports = [inputs.niri-firefox-router.homeManagerModules.default];
    programs.niri-firefox-router = {
      enable = true;
      defaultBrowser = true;
    };
  };
}
