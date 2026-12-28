#!/usr/bin/env bash
# Tack keeps a merged patch when later upstream changes stop it from reversing cleanly.
# Drop each nixpkgs pull request whose merge commit is already in the channel.
# Run this inside the dev shell: the shell does not evaluate while pins.toml and the lock differ.
set -euo pipefail

pins=.tack/pins.toml
channel=$(gh api repos/NixOS/nixpkgs/commits/nixos-unstable --jq .sha)
urls=$(grep -oE 'https://github.com/NixOS/nixpkgs/pull/[0-9]+' "$pins" | sort -u || true)
for url in $urls; do
  merge=$(gh api "repos/NixOS/nixpkgs/pulls/${url##*/}" --jq 'select(.merged) | .merge_commit_sha')
  [[ -n "$merge" ]] || continue
  status=$(gh api "repos/NixOS/nixpkgs/compare/$merge...$channel" --jq .status)
  if [[ "$status" == ahead || "$status" == identical ]]; then
    echo "Dropping $url"
    sed -i -E "s#\"$url\"(, *)?##; s#, *\]#]#; /^patches = \[\]\$/d" "$pins"
  fi
done
