_: {
  flake.modules.nixos.rqbit = {
    config,
    inputs,
    pkgs,
    ...
  }: let
    homeDir = config.users.users.${config.mainUser}.home;
  in {
    age.secrets.mullvad-conf.rekeyFile = inputs.self + "/secrets/mullvad.conf.age";
    networking.wg-quick.interfaces.mullvad.configFile = config.age.secrets.mullvad-conf.path;

    environment.systemPackages = with pkgs; [
      rqbit
    ];

    systemd.services.rqbit = {
      requires = ["wg-quick-mullvad.service"];
      wantedBy = ["multi-user.target"];
      path = with pkgs; [
        rqbit
      ];
      serviceConfig = {
        Description = "Run rqbit download manager.";
        Type = "simple";
        User = config.mainUser;
        ExecStart = "${pkgs.rqbit}/bin/rqbit --bind-device=mullvad --disable-upnp-port-forward --disable-lsd server start ${homeDir}/downloads";
      };
    };

    environment.persistence."/nix/persist".users.${config.mainUser} = {
      directories = [
        ".local/share/com.rqbit.session"
      ];
    };

    services.caddy.virtualHosts."dl.danieln.de".extraConfig = ''
      basicauth * {
        ${config.webservices.basicauth}
      }
      reverse_proxy localhost:3030
    '';
  };
}
