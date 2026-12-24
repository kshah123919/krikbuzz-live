#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
state=$(git rev-parse --absolute-git-dir)

# Only a previous preview in this checkout observes this restart request.
exec 9>"$state/krikbuzz-preview.lock"
if ! flock -n 9; then
  echo "Requesting a restart of this checkout's preview..."
  touch "$state/krikbuzz-preview.restart"
  flock -w 20 9 || { echo "Preview setup still running. Try again shortly." >&2; exit 1; }
fi
rm -f "$state/krikbuzz-preview.restart"

# Refuse to touch unrelated servers, even before updating dependencies.
node scripts/ports.mjs

branch=$(git branch --show-current)
# Ignore only a loose root FETCH_HEAD. Git still refuses an incoming collision.
changes=$(git status --porcelain --untracked-files=normal | sed '/^?? FETCH_HEAD$/d')
if [[ -n "$changes" || "$branch" != main ]]; then
  echo "Local changes or non-main branch. Previewing current files without updating Git."
else
  git fetch origin main
  if git merge-base --is-ancestor HEAD origin/main; then
    git merge --ff-only --no-overwrite-ignore origin/main
  else
    echo "Local commits on main. Previewing current files without merging."
  fi
fi

echo "Preview checkout: ${branch:-detached} @ $(git rev-parse --short HEAD)"

stamp=node_modules/.krikbuzz-install
fingerprint=$(sha256sum package-lock.json package.json client/package.json server/package.json
              node --version
              npm --version)
if [[ ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]] ||
   ! npm ls --all --silent >/dev/null 2>&1; then
  npm ci --include=dev --no-fund
  mkdir -p node_modules
  printf '%s\n' "$fingerprint" > "$stamp"
else
  echo "Dependencies up to date."
fi

exec node scripts/preview.mjs "$state/krikbuzz-preview.restart"
