{inputs, ...}: {
  perSystem = {
    lib,
    system,
    ...
  }: let
    pkgs = import inputs.nixpkgs {
      inherit system;
      config.allowUnfreePredicate = pkg: lib.getName pkg == "teamspeak6-client";
    };
    # The vendor removed the beta5.2 archive referenced by nixpkgs.
    client = pkgs.teamspeak6-client.overrideAttrs (old:
      lib.optionalAttrs (old.version == "6.0.0-beta5.2") {
        version = "6.0.0-beta5.3";
        src = pkgs.fetchurl {
          url = "https://files.teamspeak-services.com/pre_releases/client/6.0.0-beta5.3/teamspeak-client.tar.xz";
          hash = "sha256-huSjPe8suSKbhvvaNLsRKYVfu76YcM6oIUGZFL83jTU=";
        };
      });
  in {
    apps.teamspeak = {
      type = "app";
      program = lib.getExe client;
      meta.description = "Launch the TeamSpeak client on demand";
    };
  };
}
