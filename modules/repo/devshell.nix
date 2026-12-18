{inputs, ...}: {
  imports = [inputs.agenix-rekey.flakeModule];

  perSystem = {
    pkgs,
    config,
    ...
  }: {
    agenix-rekey = {
      homeConfigurations = {};
      collectHomeManagerConfigurations = false;
    };

    packages.agenix = config.agenix-rekey.package;
    devShells.default = pkgs.mkShell {
      shellHook = config.pre-commit.installationScript;
      inputsFrom = [config.pre-commit.devShell];
      packages = [
        config.agenix-rekey.package
        pkgs.age-plugin-fido2-hmac
        pkgs.tack
      ];
    };
  };
}
