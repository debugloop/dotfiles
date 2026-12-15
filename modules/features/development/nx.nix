_: {
  flake.modules.nixos.nx = {config, ...}: {
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      {
        directory = ".nx";
        mode = "0700";
      }
    ];
  };

  flake.modules.homeManager.nx = {
    config,
    lib,
    pkgs,
    ...
  }: let
    cache = "${config.home.homeDirectory}/.cache";
    cacheVars = {
      NX_NATIVE_FILE_CACHE_DIRECTORY = "${cache}/nx-native";
      NODE_COMPILE_CACHE = "${cache}/node-compile-cache";
      # Without a store-dir, pnpm runs outside a worktree (for example in an Nx temp dir)
      # put a store in /tmp/.pnpm-store on the RAM-backed tmpfs. The worktrees in ~/code
      # already use this store. It must be on the same mount as node_modules for hardlinks.
      pnpm_config_store_dir = "${config.home.homeDirectory}/code/.pnpm-store";
    };
    # Nx creates /tmp/tmp-<pid>-<random> install dirs and leaves them behind when the
    # process exits without cleanup. Remove the ones whose process is gone.
    pruneNxTmp = pkgs.writeShellScript "prune-nx-tmp" ''
      shopt -s nullglob
      for dir in /tmp/tmp-*-*/; do
        dir=''${dir%/}
        [[ -O $dir && -f $dir/package.json ]] || continue
        ${pkgs.gnugrep}/bin/grep -q '"nx"' "$dir/package.json" || continue
        pid=''${dir#/tmp/tmp-}
        pid=''${pid%%-*}
        [[ $pid =~ ^[0-9]+$ && ! -e /proc/$pid ]] || continue
        ${pkgs.coreutils}/bin/rm -rf -- "$dir"
      done
    '';
  in {
    home.sessionVariables = cacheVars;
    systemd.user = {
      sessionVariables = cacheVars;
      services.prune-nx-tmp = {
        Unit.Description = "Remove Nx temp install dirs of exited processes";
        Service = {
          Type = "oneshot";
          ExecStart = "${pruneNxTmp}";
        };
      };
      timers.prune-nx-tmp = {
        Unit.Description = "Remove leftover Nx temp install dirs hourly";
        Timer = {
          OnCalendar = "hourly";
          Persistent = true;
        };
        Install.WantedBy = ["timers.target"];
      };
    };
    home.activation.createNodeCompileCache = lib.hm.dag.entryAfter ["writeBoundary"] ''
      run ${pkgs.coreutils}/bin/install -d -m 0700 -- ${lib.escapeShellArg cacheVars.NODE_COMPILE_CACHE}
    '';
  };
}
