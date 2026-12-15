_: {
  flake.modules.nixos.nvim = {config, ...}: {
    environment.sessionVariables = {
      EDITOR = "nvim";
      VISUAL = "nvim";
    };
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      ".backup"
      ".undo"
    ];
  };

  flake.modules.homeManager.nvim = {
    pkgs,
    config,
    lib,
    ...
  }: let
    diffbandit = import ./_diffbandit.nix {inherit pkgs;};
    checkout = config.dotfiles.nvim.diffbanditCheckout;
    diffbanditScript =
      if checkout == null
      then "bin/diffbandit"
      else
        pkgs.writeShellScript "diffbandit-checkout" ''
          exec ${lib.escapeShellArg "${checkout}/bin/diffbandit"} "$@"
        '';
  in {
    options.dotfiles.nvim.diffbanditCheckout = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "Absolute path to a live DiffBandit checkout. If unset, use the pinned release.";
    };

    config = {
      programs.neovim = {
        enable = true;
        viAlias = true;
        vimAlias = true;
        defaultEditor = true;
        # new defaults as of 26.05; set explicitly to silence warnings
        withRuby = false;
        withPython3 = false;
      };

      home.packages = [
        (pkgs.stdenvNoCC.mkDerivation {
          pname = "diffbandit";
          version =
            if checkout == null
            then diffbandit.version
            else "checkout";
          src =
            if checkout == null
            then diffbandit.src
            else null;
          dontUnpack = checkout != null;
          nativeBuildInputs = [pkgs.makeWrapper];
          dontBuild = true;
          installPhase = ''
            runHook preInstall
            install -Dm755 ${diffbanditScript} "$out/bin/diffbandit"
            patchShebangs "$out/bin/diffbandit"
            wrapProgram "$out/bin/diffbandit" \
              --prefix PATH : ${lib.makeBinPath [pkgs.git pkgs.coreutils]} \
              --set-default DIFFBANDIT_NVIM ${lib.getExe config.programs.neovim.finalPackage}
            ln -s diffbandit "$out/bin/git-diffbandit"
            runHook postInstall
          '';
          meta.mainProgram = "diffbandit";
        })
      ];

      home.sessionVariables = {
        MANPAGER = "nvim +Man!";
      };

      xdg.configFile = {
        "nvim/init.lua".source = config.lib.file.mkOutOfStoreSymlink "${config.dotfiles.root}/modules/features/development/nvim/init.lua";
        "nvim/lua".source = config.lib.file.mkOutOfStoreSymlink "${config.dotfiles.root}/modules/features/development/nvim/lua";
        "nvim/lsp".source = config.lib.file.mkOutOfStoreSymlink "${config.dotfiles.root}/modules/features/development/nvim/lsp";
        "nvim/ftplugin".source = config.lib.file.mkOutOfStoreSymlink "${config.dotfiles.root}/modules/features/development/nvim/ftplugin";
        "nvim/after".source = config.lib.file.mkOutOfStoreSymlink "${config.dotfiles.root}/modules/features/development/nvim/after";
      };

      xdg.dataFile =
        {
          "nvim/site/parser".source = "${pkgs.symlinkJoin {
            name = "treesitter-parsers";
            paths =
              pkgs.vimPlugins.nvim-treesitter.withAllGrammars.dependencies;
          }}/parser";
          "nvim/site/queries".source = "${pkgs.vimPlugins.nvim-treesitter.withAllGrammars}/runtime/queries";
          "nvim/site/pack/nixpkgs/start/${lib.getName diffbandit}".source =
            if checkout == null
            then diffbandit
            else config.lib.file.mkOutOfStoreSymlink checkout;
        }
        // builtins.listToAttrs (
          map (plug: {
            name = "nvim/site/pack/nixpkgs/start/${lib.getName plug}";
            value.source = plug;
          })
          (import ./_plugins.nix {inherit pkgs;})
        );
    };
  };
}
