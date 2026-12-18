{self, ...}: {
  # Nix CI discovers packages, so local flake checks needn't build whole systems.
  perSystem = {lib, ...}: {
    packages =
      lib.mapAttrs'
      (name: host: lib.nameValuePair "system-${name}" host.config.system.build.toplevel)
      self.nixosConfigurations;
  };
}
