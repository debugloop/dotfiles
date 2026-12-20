_: {
  flake.modules.homeManager.hcom_desktop = {
    config,
    lib,
    pkgs,
    ...
  }: let
    hcom = config.dotfiles.hcom;
    hcomDir = "${config.programs.pi-coding-agent.configDir}/hcom";
    window = pkgs.writeShellScript "hcom-window" (builtins.readFile ./hcom_desktop/window.sh);
    placement = pkgs.writeShellApplication {
      name = "hcom-placement";
      runtimeInputs = [pkgs.jq pkgs.coreutils];
      text = builtins.readFile ./hcom_desktop/placement.sh;
    };
    focusUrl = pkgs.writeShellApplication {
      name = "hcom-focus-url";
      runtimeInputs = [hcom.command config.programs.kitty.package pkgs.libnotify pkgs.util-linux pkgs.python3];
      text = lib.replaceStrings ["@scripts@" "@lifecycle@"] ["${./hcom_desktop}" "${hcom.lifecycle}"] (builtins.readFile ./hcom_desktop/focus-url.sh);
    };
    desktopEntry = pkgs.makeDesktopItem {
      name = "hcom-focus";
      desktopName = "Focus hcom Agent";
      exec = "${lib.getExe focusUrl} %u";
      mimeTypes = ["x-scheme-handler/hcom-focus"];
      noDisplay = true;
    };
    presets = lib.genAttrs ["niri-here" "niri-above" "niri-below" "niri-fresh" "niri-first" "niri-desktop"] (name: {
      open = ["${window}" (lib.removePrefix "niri-" name) "{instance_name}" "{tool}" "{cwd}" "{script}"];
      close = ["kitten" "@" "close-window" "--match" "id:{pane_id}"];
      close_on_exit = true;
      binary = "open-window";
      pane_id_env = "KITTY_WINDOW_ID";
    });
  in {
    config = lib.mkIf hcom.enable {
      dotfiles.hcom = {
        terminalPresets = presets // lib.genAttrs ["kitty" "kitty-tab" "kitty-split"] (_: {pane_id_env = "KITTY_WINDOW_ID";});
        commandSetup = builtins.readFile ./hcom_desktop/command.sh;
      };
      home.file."${hcomDir}/scripts/focus.py".source = ./hcom_desktop/hcom-focus.py;
      home.packages = [placement focusUrl desktopEntry];
      xdg.mimeApps = {
        enable = true;
        defaultApplications."x-scheme-handler/hcom-focus" = "hcom-focus.desktop";
      };
      programs.kitty.settings.url_prefixes = "file ftp ftps gemini git gopher http https irc ircs kitty mailto news sftp ssh hcom-focus";
    };
  };
}
