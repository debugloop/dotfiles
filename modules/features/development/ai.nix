{inputs, ...}: {
  flake.modules.nixos.ai = {config, ...}: {
    # Persist mutable AI-tool state across reboots (root is tmpfs).
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      ".pi"
      ".agents"
      ".codex"
    ];
  };

  flake.modules.homeManager.ai = {
    config,
    pkgs,
    ...
  }: {
    imports = [inputs.self.modules.homeManager.pi];
    dotfiles.pi.checkout = "${config.home.homeDirectory}/code/pi";
    programs.pi-coding-agent = {
      enable = true;

      # pi installs npm/git packages at runtime, so it needs node + npm on PATH.
      extraPackages = [pkgs.nodejs];
    };

    home.packages = with pkgs; [
      codex
      htmlq
      nodejs
    ];
  };
}
