_: {
  flake.modules.nixos.voxtype = {
    config,
    inputs,
    lib,
    pkgs,
    ...
  }: let
    sleepModes = ["suspend" "hibernate" "hybrid-sleep" "suspend-then-hibernate"];
    systemctl = lib.getExe' pkgs.systemd "systemctl";
    userSystemctl = "${systemctl} --user --machine=${config.mainUser}@.host";
  in {
    users.users.${config.mainUser}.extraGroups = ["input"];

    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      ".local/share/voxtype/models"
    ];

    backup.exclude = [
      "home/${config.mainUser}/.local/share/voxtype/models"
    ];

    home-manager.users.${config.mainUser}.imports = [inputs.self.modules.homeManager.voxtype];

    # Whisper can return invalid text after suspend on NVIDIA until it reloads the model.
    systemd.services.voxtype-resume = lib.mkIf (builtins.elem "nvidia" config.services.xserver.videoDrivers) {
      description = "Restart Voxtype after resume";
      wantedBy = map (mode: "${mode}.target") sleepModes;
      after = map (mode: "systemd-${mode}.service") sleepModes;
      serviceConfig = {
        Type = "oneshot";
        ExecCondition = "${userSystemctl} --quiet is-active voxtype.service";
        ExecStart = "${userSystemctl} --no-block try-restart voxtype.service";
        TimeoutStartSec = "10s";
      };
    };
  };

  flake.modules.homeManager.voxtype = {
    config,
    lib,
    pkgs,
    ...
  }: {
    services.voxtype = {
      enable = true;
      package = pkgs.voxtype-vulkan;
      loadModels = [config.services.voxtype.settings.whisper.model];
      environment = {
        PATH = lib.makeBinPath [pkgs.voxtype-vulkan pkgs.quickshell];
        QT_SCALE_FACTOR = "1.25";
        VOXTYPE_OSD_QML_PATH = "${pkgs.voxtype-vulkan.src}/quickshell";
      };

      settings = {
        hotkey = {
          enabled = true;
          key = "F13";
          mode = "push_to_talk";
        };

        whisper = {
          model = lib.mkDefault "base.en";
          language = "en";
          initial_prompt = "NixOS, Nix, Home Manager, Neovim, Niri, Wayland, systemd, Kubernetes, TypeScript, Voxtype, pi.";
        };

        osd = {
          enabled = true;
          frontend = "quickshell";
        };

        output = {
          mode = "type";
          fallback_to_clipboard = true;
          wait_for_modifier_release = true;
          shift_enter_newlines = true;
          notification.on_transcription = false;
        };

        text = {
          smart_auto_submit = true;
          spoken_punctuation = false;
          replacements = {
            "insert new line" = "\n";
            "insert newline" = "\n";
            "insert bullet" = "\n * ";
            "insert colon" = ":";
            "insert dash" = "-";
            "insert tick" = "`";
          };
        };
      };
    };

    wayland.windowManager.niri.settings.binds."XF86Favorites" = {
      _props.repeat = false;
      spawn = ["${pkgs.voxtype-vulkan}/bin/voxtype" "record" "toggle"];
    };

    systemd.user.services.voxtype = {
      Unit = {
        After = ["graphical-session.target"];
        PartOf = lib.mkForce ["graphical-session.target"];
        Requisite = ["graphical-session.target"];
      };
      Install.WantedBy = lib.mkForce ["graphical-session.target"];
    };
  };
}
