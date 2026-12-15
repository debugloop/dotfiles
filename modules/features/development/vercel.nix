_: {
  flake.modules.nixos.vercel = {config, ...}: {
    environment.persistence."/nix/persist".users.${config.mainUser}.directories = [
      {
        directory = ".local/share/com.vercel.cli";
        mode = "0700";
      }
    ];
  };

  flake.modules.homeManager.vercel = {pkgs, ...}: let
    vercel = pkgs.buildNpmPackage rec {
      pname = "vercel";
      version = "64.7.0";

      src = pkgs.fetchurl {
        url = "https://registry.npmjs.org/vercel/-/vercel-${version}.tgz";
        hash = "sha512-/2ze0K7OVfjDbh6eWQmCCOoAa3MDcbZX3OYljobcougiyqCMakLTAtj5H8aKubgD5IM1+otUMxvYcvlo6pv0Ng==";
      };

      postPatch = ''
        ${pkgs.lib.getExe pkgs.jq} 'del(.devDependencies)' package.json > package.json.runtime
        mv package.json.runtime package.json
        cp ${./vercel/package-lock.json} package-lock.json
      '';

      npmDepsHash = "sha256-7uFvhN98VW1jlLkcgKGGqpv1nG2czL385wl2sgf7bz8=";
      npmRebuildFlags = ["--ignore-scripts"];
      dontNpmBuild = true;

      meta.mainProgram = "vercel";
    };
  in {
    home = {
      sessionVariables.VERCEL_TELEMETRY_DISABLED = "1";
      packages = [vercel];
    };
  };
}
