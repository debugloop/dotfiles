#!/usr/bin/env bash
set -euo pipefail

keyring_dir=$1

# Keep all existing keyring data, including passwords and the default selection.
shopt -s nullglob dotglob
entries=("$keyring_dir"/*)
if (( ${#entries[@]} > 0 )); then
    exit 0
fi

# LUKS protects these files. The keyring has no separate encryption.
umask 077
mkdir -p -- "$keyring_dir"
cat > "$keyring_dir/login.keyring" <<'EOF'
[keyring]
display-name=Login
ctime=0
mtime=0
lock-on-idle=false
lock-after=false
EOF
printf 'login\n' > "$keyring_dir/default"
