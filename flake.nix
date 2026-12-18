{
  description = "debugloop/dotfiles";

  outputs = {self}: let
    pins = builtins.removeAttrs (import ./.tack) ["_meta" "_patched" "__functor"];
    inputs = pins // {inherit self;};
  in
    inputs.flake-parts.lib.mkFlake {inherit inputs;} {
      perSystem = {system, ...}: {_module.args.pkgs = inputs.nixpkgs.legacyPackages.${system};};
      imports = import ./lib/import-tree.nix ./modules;
    };
}
