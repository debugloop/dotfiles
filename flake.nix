{
  description = "debugloop/dotfiles";

  outputs = args @ {self, ...}: let
    pins = removeAttrs ((import ./.tack) {overrides = args.tackOverrides or {};}) ["_meta" "_patched" "__functor"];
    inputs = pins // {inherit self;};
  in
    inputs.flake-parts.lib.mkFlake {inherit inputs;} {
      perSystem = {system, ...}: {_module.args.pkgs = inputs.nixpkgs.legacyPackages.${system};};
      imports = import ./lib/import-tree.nix ./modules;
    };
}
