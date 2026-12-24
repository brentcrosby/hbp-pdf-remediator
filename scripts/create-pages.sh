#!/usr/bin/env bash
# Optional first publication from a clean copy. Never target an existing repo.
set -euo pipefail
cd "$(dirname "$0")/.."
gh auth status --hostname github.com
owner="$(gh api user --jq .login)"
repo="$owner/hbp-pdf-remediator"
if gh repo view "$repo" >/dev/null 2>&1; then
    echo "Repository $repo already exists. No changes made." >&2
    exit 1
fi
npm ci
npm test
npm run build
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
mkdir -p "$stage/src" "$stage/test" "$stage/scripts" "$stage/docs"
# Keep private or untracked inputs out even if someone added them locally.
cp .gitignore LICENSE ARCHITECTURE.md PREFLIGHT.md PRIVACY.md README.md TESTING.md THIRD-PARTY.txt \
   index.html package.json package-lock.json vite.config.js "$stage/"
cp src/{titles,features,ua,check,tables,glyphs,core,document,engine,layout,streams,structure,ui,worker}.js src/style.css "$stage/src/"
cp test/{titles.test.js,preflight.test.js,glyphs.test.js,layout.test.js,features.test.js,browser.py,engine.test.js,fixtures.js,requirements.txt,validate.py} "$stage/test/"
cp scripts/{create-pages.sh,saxes-license.txt,offline.mjs,notices.mjs,publish-assets.mjs} "$stage/scripts/"
cp -R dist/. "$stage/docs/"
cd "$stage"
if find . -iname '*.pdf' | grep -q .; then
    echo 'Unexpected PDF found. No upload attempted.' >&2
    exit 1
fi
git init -q -b main
git add .
git -c user.name="$owner" -c user.email="$owner@users.noreply.github.com" \
    commit -qm "Build local HBP PDF remediator and publish static browser app"
gh repo create "$repo" --public --source=. --remote=origin --push \
    --description "Experimental local browser tool for HBP report accessibility. No government affiliation."
gh api --method POST "repos/$repo/pages" -f 'source[branch]=main' -f 'source[path]=/docs' --jq .html_url
printf 'Repository https://github.com/%s\n' "$repo"
