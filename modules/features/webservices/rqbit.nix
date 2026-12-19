_: {
  flake.modules.nixos.rqbit = {
    config,
    inputs,
    lib,
    pkgs,
    ...
  }: {
    age.secrets.mullvad-conf.rekeyFile = inputs.self + "/secrets/mullvad.conf.age";
    # Keep Table = off and omit DNS in the profile. Only rqbit binds to the tunnel.
    networking.wg-quick.interfaces.mullvad.configFile = config.age.secrets.mullvad-conf.path;
    systemd.services.wg-quick-mullvad = {
      restartTriggers = [(builtins.hashFile "sha256" config.age.secrets.mullvad-conf.file)];
      path = [pkgs.iproute2];
      # Use the VPN default routes only for sockets bound to mullvad.
      postStart = ''
        for family in -4 -6; do
          ip "$family" route add default dev mullvad table 51820
          ip "$family" rule add oif mullvad lookup 51820
        done
      '';
      preStop = lib.mkBefore ''
        for family in -4 -6; do
          ip "$family" rule del oif mullvad lookup 51820 || true
        done
      '';
    };

    environment.systemPackages = with pkgs; [
      rqbit
    ];

    systemd.services.rqbit = {
      description = "Run rqbit download manager";
      bindsTo = ["wg-quick-mullvad.service"];
      after = ["wg-quick-mullvad.service"];
      wantedBy = ["wg-quick-mullvad.service"];
      serviceConfig = {
        Type = "simple";
        User = config.mainUser;
        ExecStart = "${pkgs.rqbit}/bin/rqbit --bind-device=mullvad --disable-upnp-port-forward --disable-lsd server start /srv/media";
      };
    };

    environment.persistence."/nix/persist".users.${config.mainUser} = {
      directories = [
        ".local/share/com.rqbit.session"
      ];
    };

    services.caddy.virtualHosts."dl.bugpara.de".extraConfig = ''
      basicauth * {
        ${config.webservices.basicauth}
      }
      reverse_proxy localhost:3030
    '';
  };
}
