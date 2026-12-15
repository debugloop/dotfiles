_: {
  flake.modules.nixos.claude_code = {config, ...}: {
    environment.persistence."/nix/persist".users.${config.mainUser} = {
      directories = [
        {
          directory = ".claude";
          mode = "0700";
        }
      ];
      files = [".claude.json"];
    };
  };

  flake.modules.homeManager.claude_code = {
    programs.claude-code.enable = true;
  };
}
