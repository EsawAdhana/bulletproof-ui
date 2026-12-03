#!/usr/bin/env bash
# Sets up and resets the expo demo app: a copy of fixtures/next-app in its own
# git repo, with the Bulletproof hooks installed, so a live demo never touches
# a real project.
#
#   demo/expo.sh setup <dir>   copy the fixture app to <dir> and install the hooks
#   demo/expo.sh reset <dir>   throw away the last demo's edits in <dir>
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
cmd="${1:-}"
dir="${2:-}"
[ -n "$cmd" ] && [ -n "$dir" ] || { echo "usage: demo/expo.sh setup|reset <dir>" >&2; exit 2; }

case "$cmd" in
  setup)
    [ -e "$dir" ] && { echo "$dir already exists. Pick a new folder, or run reset on it." >&2; exit 1; }
    [ -d "$here/fixtures/next-app/node_modules" ] || (cd "$here/fixtures/next-app" && npm install)
    mkdir -p "$dir"
    # Copy-on-write where the disk supports it, so node_modules takes no extra space.
    (cd "$here/fixtures/next-app" && find . -mindepth 1 -maxdepth 1 ! -name .next -exec cp -c -R {} "$dir/" \; 2>/dev/null) ||
      (cd "$here/fixtures/next-app" && find . -mindepth 1 -maxdepth 1 ! -name .next -exec cp -R {} "$dir/" \;)
    git -C "$dir" init -q
    git -C "$dir" add -A
    git -C "$dir" -c user.name=demo -c user.email=demo@localhost commit -q -m "Demo app"
    node "$here/src/cli.ts" init --repo "$dir"
    echo "Demo app ready in $dir. Open Claude Code there and ask for a UI change."
    ;;
  reset)
    [ -d "$dir/.git" ] || { echo "$dir is not a demo app made by setup." >&2; exit 1; }
    [ "$(git -C "$dir" log --format=%s -1)" = "Demo app" ] || { echo "$dir has commits of its own, so reset would lose work. Stopping." >&2; exit 1; }
    git -C "$dir" reset -q --hard
    git -C "$dir" clean -q -fd
    echo "Reset $dir to the starting app."
    ;;
  *)
    echo "usage: demo/expo.sh setup|reset <dir>" >&2
    exit 2
    ;;
esac
