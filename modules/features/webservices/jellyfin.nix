_: {
  flake.modules.nixos.jellyfin = {config, ...}: {
    services = {
      jellyfin.enable = true;

      caddy.virtualHosts."jellyfin.bugpara.de".extraConfig = ''
        reverse_proxy localhost:8096
      '';
    };

    # Jellyfin reads each .mblink as a literal path, including any newline.
    systemd.services.jellyfin.preStart = ''
      library="${config.services.jellyfin.dataDir}/root/default/Storage Box"
      mkdir -p "$library"
      printf %s /srv/media > "$library/media.mblink"
    '';

    environment.persistence."/nix/persist" = {
      directories = [
        "/var/lib/jellyfin"
        "/var/cache/jellyfin"
      ];
    };
  };
}
