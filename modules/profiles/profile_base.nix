_: {
  flake.modules.nixos.profile_base = {inputs, ...}: {
    imports = with inputs.self.modules.nixos; [
      home_manager
      agenix
      agenix_rekey
      coretools
      fish
      nix
      substituters
      nvim
      terminal_browser

      network
      ssh
      locale
      account
      vm
      backup_persisted
      impermanence
    ];
  };
}
