_: {
  flake.modules.nixos.rqbit = {
    config,
    inputs,
    pkgs,
    ...
  }: {
    age.secrets.mullvad-conf.rekeyFile = inputs.self + "/secrets/mullvad.conf.age";
    networking.wg-quick.interfaces.mullvad.configFile = config.age.secrets.mullvad-conf.path;

    environment.systemPackages = with pkgs; [
      rqbit
    ];

    systemd.services.rqbit = {
      description = "Run rqbit download manager";
      bindsTo = ["wg-quick-mullvad.service"];
      after = ["wg-quick-mullvad.service"];
      wantedBy = ["multi-user.target"];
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
