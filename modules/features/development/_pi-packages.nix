{
  inputs,
  pkgs,
}: {
  compoundEngineering = import ./_compound-engineering.nix {inherit inputs pkgs;};
}
