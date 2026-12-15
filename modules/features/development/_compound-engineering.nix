# Compound Engineering for Pi. The patch moves its artifacts
# and settings out of every repository, to ~/documents/notes.
{
  inputs,
  pkgs,
}:
pkgs.runCommand "compound-engineering" {nativeBuildInputs = [pkgs.python3];} ''
  python3 ${./pi/compound-engineering/prepare.py} \
    --source ${inputs.compound-engineering} --output "$out"
''
