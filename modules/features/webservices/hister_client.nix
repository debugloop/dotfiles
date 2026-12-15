_: {
  flake.modules.nixos.hister_client = {inputs, ...}: {
    imports = [inputs.self.modules.nixos.hister];

    services.nogon.settings.app.search_url = "https://hister.bugpara.de/?q={query}";
  };
}
