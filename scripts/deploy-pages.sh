#!/usr/bin/env bash
# Publish dist/pages to the gh-pages branch, preserving the owner's encrypted sign-in (vault.json).
set -euo pipefail
REPO="$(git -C "$(dirname "$0")/.." remote get-url origin)"
SRC="$(cd "$(dirname "$0")/.." && pwd)/dist/pages"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
test -f "$SRC/index.html" || { echo "Run npm run build:pages first" >&2; exit 1; }
git clone --quiet --depth 1 --branch gh-pages "$REPO" "$WORK"
find "$WORK" -mindepth 1 -maxdepth 1 ! -name .git ! -name vault.json -exec rm -rf {} +
cp -r "$SRC"/. "$WORK"/
rm -f "$WORK/vault.json.example"
cd "$WORK"
git add -A
if git diff --cached --quiet; then echo "Nothing to publish."; exit 0; fi
git -c user.name="$(git -C "$SRC/../.." config user.name)" -c user.email="$(git -C "$SRC/../.." config user.email)" \
  commit --quiet -m "Pages: serverless build from main $(git -C "$SRC/../.." rev-parse --short HEAD)" \
  -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_012qHPVC53EBQKp8hTcZMUvK"
git push --quiet origin gh-pages
echo "Published. vault.json preserved: $(test -f vault.json && echo yes || echo 'none yet')"
