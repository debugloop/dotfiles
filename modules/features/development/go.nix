_: {
  flake.modules.nixos.go = {config, ...}: {
    backup.exclude = ["home/${config.mainUser}/go"];

    environment.persistence."/nix/persist".users.${config.mainUser}.directories = ["go"];
  };

  flake.modules.homeManager.go = {
    lib,
    pkgs,
    ...
  }: {
    programs.go = {
      enable = true;
      package =
        if pkgs.stdenv.hostPlatform.system == "x86_64-linux"
        then
          pkgs.fetchzip {
            name = "go-1.27.1-official";
            url = "https://go.dev/dl/go1.27.1.linux-amd64.tar.gz";
            hash = "sha256-pehnj+Yg/dLjAcnfYC2ps8WmPCT/CIwe80WcFqVyLOQ=";
            stripRoot = true;
          }
        else pkgs.go_1_27;
    };

    home = {
      sessionPath = [
        "$HOME/go/bin"
      ];
      packages = with pkgs; [
        delve
        gcc # for -race
        go-tools
        gofumpt
        goimports-reviser
        golangci-lint
        gopls
        gotags
        gotest
        gotests
        gotestsum
        (lib.lowPrio pkgs.gotools)
      ];
    };
  };
}
