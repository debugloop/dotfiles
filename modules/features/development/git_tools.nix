_: {
  flake.modules.homeManager.git_tools = {pkgs, ...}: {
    home.packages = with pkgs; [
      git-absorb
      jj-pre-push
      jjui
      jujutsu
      tig
      # on PATH as git-trim, so git runs it as `git trim`
      (writeShellApplication {
        name = "git-trim";
        runtimeInputs = [coreutils git gnused unixtools.column];
        text = builtins.readFile ./git_tools/git-trim.sh;
      })
    ];

    programs = {
      delta.enableJujutsuIntegration = true;
      jujutsu = {
        enable = true;
        settings.user = {
          email = "git@danieln.de";
          name = "Daniel Nägele";
        };
      };
    };
  };
}
