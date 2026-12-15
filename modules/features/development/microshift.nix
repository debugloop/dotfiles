# Local OpenShift testing uses rootful Podman separately from rootless Docker.
_: {
  flake.modules.nixos.microshift = {pkgs, ...}: let
    minc = pkgs.stdenvNoCC.mkDerivation rec {
      pname = "minc";
      version = "0.2.0";
      src = pkgs.fetchurl {
        url = "https://github.com/minc-org/minc/releases/download/v${version}/minc_linux_amd64";
        sha256 = "d9089a8e2c69d287455846a013915799be610eb899ec12183475507b3250d7a8";
      };
      dontUnpack = true;
      installPhase = "install -Dm0755 $src $out/bin/minc";
    };
  in {
    virtualisation.podman.enable = true;
    environment.systemPackages = [minc];

    # The kubeconfig minc writes names the API server 127.0.0.1.nip.io.
    networking.hosts."127.0.0.1" = ["127.0.0.1.nip.io"];

    boot.kernelModules = ["ip_tables"];

    environment.persistence."/nix/persist".directories = ["/var/lib/containers"];
    backup.exclude = ["var/lib/containers"];
  };
}
