{pkgs}: let
  action = pkgs.writeShellApplication {
    name = "noctalia-niri-action";
    runtimeInputs = [pkgs.socat pkgs.jq];
    text = ''
      response=$(printf '%s\n' "$1" | socat - "UNIX-CONNECT:$NIRI_SOCKET")
      if ! jq -e 'has("Ok")' <<< "$response" > /dev/null; then
        printf '%s\n' "$response" >&2
        exit 1
      fi
    '';
  };
  runtime = pkgs.writeText "noctalia-workspaces-runtime.luau" ''
    return {
      niri = "${pkgs.lib.getExe pkgs.niri}",
      sleep = "${pkgs.lib.getExe' pkgs.coreutils "sleep"}",
      action = "${pkgs.lib.getExe action}",
    }
  '';
  icons = pkgs.writeText "noctalia-workspace-icons.json" (builtins.toJSON (import ../_workspace_icons.nix));
  # Noctalia does not restart services when only a plugin symlink target changes.
  serviceEntry = "service-${builtins.hashString "sha256" "${./workspaces}:${runtime}:${icons}"}.luau";
in
  pkgs.runCommand "noctalia-workspaces" {} ''
    mkdir -p "$out"
    cp ${./workspaces}/plugin.toml ${./workspaces}/*.luau "$out/"
    mv "$out/service.luau" "$out/${serviceEntry}"
    substituteInPlace "$out/plugin.toml" \
      --replace-fail 'entry = "service.luau"' 'entry = "${serviceEntry}"'
    cp -r ${./workspaces}/translations "$out/"
    cp ${runtime} "$out/runtime.luau"
    cp ${icons} "$out/icons.json"
  ''
