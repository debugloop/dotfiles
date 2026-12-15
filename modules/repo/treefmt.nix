_: {
  flake-file.inputs = {
    treefmt-nix.url = "github:numtide/treefmt-nix";
    git-hooks-nix.url = "github:cachix/git-hooks.nix";
  };

  imports = [./_formatting.nix];
  flake.flakeModules.formatting = import ./_formatting.nix;
}
