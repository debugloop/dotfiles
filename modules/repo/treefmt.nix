_: {
  imports = [./_formatting.nix];
  perSystem.treefmt.settings.global.excludes = [".tack/default.nix"];
}
