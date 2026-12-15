_: {
  flake.modules.nixos.applications = {
    config,
    inputs,
    ...
  }: {
    backup.exclude = [
      "home/${config.mainUser}/.local/share/Steam"
      "home/${config.mainUser}/.thunderbird"
      "home/${config.mainUser}/.config/google-chrome"
      "home/${config.mainUser}/.config/mozilla"
    ];

    environment.persistence."/nix/persist".users.${config.mainUser} = {
      directories = [
        ".config/mozilla"
        ".thunderbird"
        ".config/google-chrome"
        ".config/Postman"
        ".config/qView"
        ".ts3client"
        ".local/share/Steam"
      ];
      files = [
        ".config/spotify/prefs"
        ".config/spotify/Users/analogbyte-user/prefs"
      ];
    };

    home-manager.users.${config.mainUser}.imports = [inputs.self.modules.homeManager.applications];
  };

  flake.modules.homeManager.applications = {pkgs, ...}: {
    home = {
      sessionVariables = {
        DEFAULT_BROWSER = "${pkgs.firefox}/bin/firefox";
        MOZ_ENABLE_WAYLAND = "1";
      };
      packages = with pkgs; [
        abiword
        dune3d
        ffmpeg-headless
        gimp
        gnumeric
        google-chrome
        inkscape
        nmgui
        obsidian
        qview
        spotify
        wireshark
        zathura
        # The vendor removed the beta5.2 archive referenced by nixpkgs.
        (teamspeak6-client.overrideAttrs (old:
          lib.optionalAttrs (old.version == "6.0.0-beta5.2") {
            version = "6.0.0-beta5.3";
            src = fetchurl {
              url = "https://files.teamspeak-services.com/pre_releases/client/6.0.0-beta5.3/teamspeak-client.tar.xz";
              hash = "sha256-huSjPe8suSKbhvvaNLsRKYVfu76YcM6oIUGZFL83jTU=";
            };
          }))
        transmission_4-gtk
      ];
    };

    programs = {
      firefox.enable = true;
      mpv = {
        enable = true;
        package = pkgs.mpv.override {yt-dlp = pkgs.yt-dlp-light;};
      };
    };
  };
}
