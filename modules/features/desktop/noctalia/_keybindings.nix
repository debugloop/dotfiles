{
  config,
  lib,
  pkgs,
  ...
}: let
  msg = args: ["${lib.getExe config.programs.noctalia.package}" "msg"] ++ args;
  media = args: {
    _props.allow-when-locked = true;
    spawn = msg args;
  };
  sendWindow = pkgs.writeShellApplication {
    name = "niri-send-to-workspace";
    runtimeInputs = [pkgs.niri pkgs.jq];
    text = ''
      if ! niri msg --json workspaces |
        jq -e --arg name "$1" 'any(.[]; .name == $name)' >/dev/null; then
        niri msg action set-workspace-name --workspace 42 "$1"
      fi
      niri msg action move-window-to-workspace --focus false "$1"
    '';
  };
  sendToWorkspace = name:
    lib.mkForce {
      spawn = ["${lib.getExe sendWindow}" name];
    };
in {
  wayland.windowManager.niri.settings.binds = {
    "Mod+D" = lib.mkForce {
      _props.repeat = false;
      spawn = msg ["panel-toggle" "launcher"];
    };
    "Mod+Ctrl+V" = {
      _props.repeat = false;
      spawn = msg ["panel-toggle" "clipboard"];
    };
    "Mod+apostrophe" = {
      _props.repeat = false;
      spawn = msg ["panel-open" "launcher" "/calc"];
    };
    "Mod+N".spawn = msg ["notification-clear-active"];
    "Mod+Slash".spawn = msg ["session" "lock"];
    "Mod+Ctrl+Slash" = lib.mkForce {
      spawn = msg ["session" "lock-and-suspend"];
    };

    "XF86AudioRaiseVolume" = media ["volume-up" "1"];
    "XF86AudioLowerVolume" = media ["volume-down" "1"];
    "Shift+XF86AudioRaiseVolume" = media ["volume-up" "5"];
    "Shift+XF86AudioLowerVolume" = media ["volume-down" "5"];
    "XF86AudioMute" = media ["volume-mute"];
    "XF86AudioMicMute" = media ["mic-mute"];
    "XF86AudioPlay" = media ["media" "toggle"];
    "XF86AudioNext" = media ["media" "next"];
    "XF86AudioPrev" = media ["media" "previous"];
    "XF86AudioStop" = media ["media" "toggle"];
    "XF86MonBrightnessUp".spawn = msg ["brightness-up"];
    "XF86MonBrightnessDown".spawn = msg ["brightness-down"];

    "Mod+Ctrl+1".set-workspace-name = "web";
    "Mod+Ctrl+2".set-workspace-name = "comm";
    "Mod+Ctrl+3".set-workspace-name = "personal";
    "Mod+Ctrl+4".set-workspace-name = "square";
    "Mod+Ctrl+5".set-workspace-name = "triangle";
    "Mod+Ctrl+6".set-workspace-name = "hexagon";
    "Mod+Ctrl+0".unset-workspace-name = {};

    "Mod+Ctrl+Shift+1" = sendToWorkspace "web";
    "Mod+Ctrl+Shift+2" = sendToWorkspace "comm";
    "Mod+Ctrl+Shift+3" = sendToWorkspace "personal";
    "Mod+Ctrl+Shift+4" = sendToWorkspace "square";
    "Mod+Ctrl+Shift+5" = sendToWorkspace "triangle";
    "Mod+Ctrl+Shift+6" = sendToWorkspace "hexagon";

    "Mod+Shift+1" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"web\")' && niri msg action move-window-to-workspace web || niri msg action move-window-to-workspace 42 && niri msg action set-workspace-name web"];};
    "Mod+Shift+2" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"comm\")' && niri msg action move-window-to-workspace comm || niri msg action move-window-to-workspace 42 && niri msg action set-workspace-name comm"];};
    "Mod+Shift+3" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"personal\")' && niri msg action move-window-to-workspace personal || niri msg action move-window-to-workspace 42 && niri msg action set-workspace-name personal"];};
    "Mod+Shift+4" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"square\")' && niri msg action move-window-to-workspace square || niri msg action move-window-to-workspace 42 && niri msg action set-workspace-name square"];};
    "Mod+Shift+5" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"triangle\")' && niri msg action move-window-to-workspace triangle || niri msg action move-window-to-workspace 42 && niri msg action set-workspace-name triangle"];};
    "Mod+Shift+6" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"hexagon\")' && niri msg action move-window-to-workspace hexagon || niri msg action move-window-to-workspace 42 && niri msg action set-workspace-name hexagon"];};

    "Mod+1" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"web\")' && niri msg action focus-workspace web || niri msg action focus-workspace 64 && niri msg action set-workspace-name web"];};
    "Mod+2" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"comm\")' && niri msg action focus-workspace comm || niri msg action focus-workspace 64 && niri msg action set-workspace-name comm"];};
    "Mod+3" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"personal\")' && niri msg action focus-workspace personal || niri msg action focus-workspace 64 && niri msg action set-workspace-name personal"];};
    "Mod+4" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"square\")' && niri msg action focus-workspace square || niri msg action focus-workspace 64 && niri msg action set-workspace-name square"];};
    "Mod+5" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"triangle\")' && niri msg action focus-workspace triangle || niri msg action focus-workspace 64 && niri msg action set-workspace-name triangle"];};
    "Mod+6" = lib.mkForce {spawn = ["fish" "-c" "niri msg -j workspaces | jq -er '.[]|select(.name==\"hexagon\")' && niri msg action focus-workspace hexagon || niri msg action focus-workspace 64 && niri msg action set-workspace-name hexagon"];};
  };
}
