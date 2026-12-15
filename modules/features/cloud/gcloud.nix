_: {
  flake.modules.nixos.gcloud = {config, ...}: {
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      {
        directory = ".config/gcloud";
        mode = "0700";
      }
    ];
  };

  flake.modules.homeManager.gcloud = {pkgs, ...}: {
    home.packages = [
      (pkgs.google-cloud-sdk.withExtraComponents [pkgs.google-cloud-sdk.components.gke-gcloud-auth-plugin])
    ];
  };
}
