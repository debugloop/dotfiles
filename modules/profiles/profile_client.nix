_: {
  flake.modules.nixos.profile_client = {
    config,
    inputs,
    ...
  }: {
    imports = with inputs.self.modules.nixos; [
      applications
      audio
      bluetooth
      cloud_tools
      desktop
      display
      fonts
      fwupd
      graphics
      magic_trackpad
      power
      scanning
      udev
      usb_wake
      networkmanager
      niri
      noctalia
      substituters
      sudo_u2f
      printing
      theme
      docker
      flatpak
      voxtype
      # zed
    ];

    services.tailscale.extraSetFlags = ["--operator=${config.mainUser}"];

    backup.exclude = [
      "home/${config.mainUser}/scratch"
      "home/${config.mainUser}/downloads"
    ];

    home-manager.users.${config.mainUser}.imports = [inputs.self.modules.homeManager.profile_client];
  };

  flake.modules.homeManager.profile_client = {
    inputs,
    pkgs,
    ...
  }: {
    imports = with inputs.self.modules.homeManager; [
      failure_notify
      ghostty
      kitty
      cloud_tools
      noctalia
      agent_picker
      open_window
      wl_kbptr
    ];

    dotfiles.hcom.desktop.enable = true;

    home.packages = with pkgs; [
      jupyter
    ];
  };
}
