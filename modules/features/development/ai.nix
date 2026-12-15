{inputs, ...}: let
  codexFor = pkgs:
    pkgs.codex.overrideAttrs (finalAttrs: _: {
      version = "0.177.4";
      # Commit behind the rust-v${version} tag; build_id() requires a full SHA.
      buildCommit = "50c90d2e9294930c2a5ee77eb106498f1e2a096e";
      src = pkgs.fetchFromGitHub {
        owner = "openai";
        repo = "codex";
        rev = finalAttrs.buildCommit;
        hash = "sha256-KPYgvk+sJ68urq3E+J/HlvAhv18s21kSCJ0f+z62ABA=";
      };
      cargoHash = "sha256-VhI0Y14sF+WoMW8TF6tJe1/Km1qcJ0P582tU1Z3zsqs=";
    });
in {
  flake.modules.nixos.ai = {config, ...}: {
    # Persist mutable AI-tool state across reboots (root is tmpfs).
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      ".pi"
      ".agents"
      ".codex"
    ];
  };

  flake.modules.homeManager.ai = {pkgs, ...}: {
    imports = [inputs.self.modules.homeManager.pi];
    programs.pi-coding-agent = {
      enable = true;

      # pi installs npm/git packages at runtime, so it needs node + npm on PATH.
      extraPackages = [pkgs.nodejs];
    };

    home.packages = with pkgs; [
      (codexFor pkgs)
      htmlq
      nodejs
    ];
  };
}
