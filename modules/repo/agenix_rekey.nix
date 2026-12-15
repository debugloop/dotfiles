_: {
  flake-file.inputs.agenix-rekey = {
    url = "github:oddlama/agenix-rekey";
    inputs = {
      flake-compat.follows = "git-hooks-nix/flake-compat";
      pre-commit-hooks.follows = "git-hooks-nix";
    };
  };
}
