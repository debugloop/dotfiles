_: {
  flake-file.inputs.niri-firefox-router = {
    url = "github:debugloop/niri-link-router/v0.2.3";
    inputs.pre-commit-hooks.follows = "git-hooks-nix";
  };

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
