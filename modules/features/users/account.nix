_: {
  flake.modules.nixos.account = {
    config,
    inputs,
    lib,
    pkgs,
    ...
  }: {
    options.mainUser = lib.mkOption {
      type = lib.types.str;
      description = "The primary user account name.";
    };

    config = {
      mainUser = "danieln";

      age.secrets.login_password_hash.rekeyFile = inputs.self + "/secrets/login_password_hash.age";

      users = {
        mutableUsers = false;
        users.${config.mainUser} = {
          isNormalUser = true;
          extraGroups = ["wheel" "video" "dialout"];
          shell = pkgs.fish;
          hashedPasswordFile = config.age.secrets.login_password_hash.path;
          openssh.authorizedKeys.keys = [
            "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBXLvABfBx2ThhJ/nUYaLFu2QyLYomOn4BrKUnbwGeWk danieln@simmons"
            "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGO/7gSRKMzTR1bSjpirDN/AIG4Mw55GyiLck9ppvzj2 JuiceSSH"
          ];
        };

        users.root = {
          # NOTE: This is of course not smart, but should not matter as it is only
          # usable locally. Having this hash outside agenix keeps a backdoor for
          # myself open in case something goes wrong with agenix, impermanence, or
          # anything else.
          initialHashedPassword = "$y$j9T$1DGnFy3m6PTbQoYB5kICV1$7gzz.2guf2Lj1wy4uo.YR0r1TfhI6/OTvjSi7.Tcm56";
        };
      };

      # The leading BEL makes the terminal ring when sudo asks for a password.
      security.sudo.extraConfig = let
        bell = builtins.fromJSON ''"\u0007"'';
      in ''
        Defaults passprompt="${bell}[sudo] password for %p: "
      '';

      home-manager.users.${config.mainUser}.imports = [inputs.self.modules.homeManager.profile_user_base];
    };
  };
}
