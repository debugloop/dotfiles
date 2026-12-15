{pkgs}:
pkgs.vimUtils.buildVimPlugin {
  pname = "diffbandit.nvim";
  version = "0.4.0";
  src = pkgs.fetchFromGitHub {
    owner = "CoreyKaylor";
    repo = "diffbandit.nvim";
    tag = "v0.4.0";
    hash = "sha256-Wv/wgff387razWg7mk24SZgzZiapS1C74o9TPzwd1Hk=";
  };
}
