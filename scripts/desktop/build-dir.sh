#!/usr/bin/env bash
# ONE reusable desktop build dir instead of a fresh /tmp/ib-desktop-<ver> per
# release (each left ~4.4 GB behind).
#
#   scripts/desktop/build-dir.sh prepare <git-ref>   → prints the build dir
#       ~/.infinibot/build/desktop (override: IB_DESKTOP_BUILD_DIR), a git
#       worktree of this repo checked out DETACHED at <ref> (reset --hard +
#       clean of tracked/untracked files, node_modules kept between releases
#       so `pnpm install` is a few seconds with the shared pnpm store).
#   scripts/desktop/build-dir.sh clean               → after a SUCCESSFUL publish:
#       deletes the build artifacts (out/, dist/, release staging, electron
#       dist) but keeps the worktree + node_modules for the next release.
#   scripts/desktop/build-dir.sh purge               → removes the whole dir.
#
# Never builds in live-release. Publish from <dir>/out with
# scripts/desktop/publish-github-release.sh as before.
set -euo pipefail
CMD=${1:?prepare|clean|purge}
REPO=$(cd "$(dirname "$0")/../.." && pwd)
DIR=${IB_DESKTOP_BUILD_DIR:-$HOME/.infinibot/build/desktop}
case "$CMD" in
  prepare)
    REF=${2:?git ref}
    git -C "$REPO" fetch origin --quiet || true
    if [ ! -e "$DIR/.git" ]; then
      mkdir -p "$(dirname "$DIR")"
      git -C "$REPO" worktree prune
      git -C "$REPO" worktree add --detach "$DIR" "$REF" >&2
    else
      git -C "$DIR" checkout --quiet --detach "$REF"
      git -C "$DIR" reset --quiet --hard "$REF"
      # Untracked + ignored leftovers of the previous release, except deps.
      git -C "$DIR" clean -fdxq -e node_modules -e '**/node_modules'
    fi
    echo "$DIR"
    ;;
  clean)
    [ -d "$DIR" ] || { echo "no build dir $DIR"; exit 0; }
    before=$(du -sxB1 "$DIR" 2>/dev/null | cut -f1)
    rm -rf "$DIR"/out "$DIR"/dist "$DIR"/release "$DIR"/apps/desktop/out "$DIR"/apps/desktop/dist \
      "$DIR"/electron/out "$DIR"/electron/dist "$DIR"/electron/release "$DIR"/.stage "$DIR"/stage
    # electron-builder output override (directories.output = IB_DESKTOP_OUT), only inside the build dir.
    case "${IB_DESKTOP_OUT:-}" in "$DIR"/*) rm -rf "$IB_DESKTOP_OUT" ;; esac
    after=$(du -sxB1 "$DIR" 2>/dev/null | cut -f1)
    echo "cleaned $DIR: $(( (before - after) / 1048576 )) MB of build artifacts removed (worktree + node_modules kept)"
    ;;
  purge)
    if git -C "$REPO" worktree list --porcelain | grep -qx "worktree $DIR"; then
      git -C "$REPO" worktree remove --force "$DIR"
    else
      rm -rf "$DIR"
    fi
    git -C "$REPO" worktree prune
    echo "removed $DIR"
    ;;
  *) echo "usage: $0 prepare <ref> | clean | purge"; exit 2 ;;
esac
