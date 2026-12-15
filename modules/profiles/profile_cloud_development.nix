_: {
  flake.modules.nixos.profile_cloud_development = {
    config,
    inputs,
    ...
  }: {
    imports = with inputs.self.modules.nixos; [
      amp
      aws
      build_tools
      claude_code
      gcloud
      kind
      kubernetes
      microshift
      mise
      nx
      onepassword
      slack
      vercel
    ];
    home-manager.users.${config.mainUser}.imports = [inputs.self.modules.homeManager.profile_cloud_development];
  };
  flake.modules.homeManager.profile_cloud_development = {inputs, ...}: {
    imports = with inputs.self.modules.homeManager; [
      amp
      aws
      build_tools
      bun
      chromedriver
      claude_code
      gcloud
      kind
      kubernetes
      kubernetes_channels
      mise
      nx
      onepassword
      slack
      uv
      vercel
      weaver
    ];
  };
}
