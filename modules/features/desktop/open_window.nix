_: let
  qviewAppId = "^com\\.interversehq\\.qView(\\.desktop)?$";

  # Uses kitty and niri from PATH, so `niri msg` matches the running compositor.
  packageFor = pkgs:
    pkgs.writeShellApplication {
      name = "open-window";
      runtimeInputs = with pkgs; [coreutils gawk gnused jq procps socat util-linux];
      text =
        builtins.replaceStrings
        ["@title-policy@" "@qview@" "@qview-app-id@"]
        ["${./kitty_remote_control.py}" "${pkgs.qview}/bin/qview" qviewAppId]
        (builtins.readFile ./open_window/open-window.sh);
    };
in {
  perSystem = {pkgs, ...}: {
    packages.open-window = packageFor pkgs;
  };

  flake.modules.homeManager.open_window = {pkgs, ...}: {
    home.packages = [(packageFor pkgs)];

    wayland.windowManager.niri.settings._children = [
      {environment.OPEN_WINDOW_QVIEW_RULE = "1";}
      {
        window-rule._children = [
          {match._props.app-id = "^open-window-staging-[0-9a-f]{32}$";}
          {match._props.app-id = qviewAppId;}
          {open-on-workspace = "launcher-staging";}
          {open-focused = false;}
        ];
      }
    ];
  };
}
