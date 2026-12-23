{
  description = "debugloop/dotfiles";

  # By default, use Tack's Pi pin. Override this input to test another Pi source.
  inputs.pi = {
    url = "path:./lib/pi-override";
    flake = false;
  };
  outputs = {
    self,
    pi,
  }: let
    tack = import ./.tack;
    # Tack only reads patched trees from the store. Build missing ones first, so that
    # CI and other machines can evaluate this flake without `tack materialize`.
    patched = removeAttrs (tack {system = "x86_64-linux";})._patched ["_nested"];
    pins =
      builtins.deepSeq (map builtins.readDir (builtins.attrValues patched))
      (removeAttrs tack ["_meta" "_patched" "__functor"]);
    inputs =
      pins
      // {
        inherit self;
        pi =
          if builtins.pathExists (pi + "/PI-OVERRIDE-PLACEHOLDER.md")
          then pins.pi
          else pi;
      };
  in
    inputs.flake-parts.lib.mkFlake {inherit inputs;} {
      perSystem = {system, ...}: {_module.args.pkgs = inputs.nixpkgs.legacyPackages.${system};};
      imports = import ./lib/import-tree.nix ./modules;
    };
}
