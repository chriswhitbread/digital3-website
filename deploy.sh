#!/usr/bin/env bash
# Build + deploy digital3.com.au to Cloudflare.
# Substitutes {{VERSION}} in index.html with the current date in Australia/Sydney.

set -euo pipefail

cd "$(dirname "$0")"

VERSION="v$(TZ=Australia/Sydney date +%Y.%m.%d)"
echo "Building with version: $VERSION"

rm -rf build
mkdir -p build
# Use awk for portable in-place templating (sed -i differs between BSD/GNU).
awk -v v="$VERSION" '{ gsub(/\{\{VERSION\}\}/, v); print }' index.html > build/index.html

# Ship the brand assets (favicons, app icons, logo marks) referenced by index.html.
cp -R assets build/assets

echo "Deploying to Cloudflare..."
# wrangler's OAuth path can return a spurious "Authentication error [code: 10000]".
# Pass the existing OAuth token explicitly as an API token, which deploys reliably.
# (Falls back to plain `wrangler deploy` if the token file isn't found.)
TOKEN_FILE="$HOME/Library/Preferences/.wrangler/config/default.toml"
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ] && [ -f "$TOKEN_FILE" ]; then
  CLOUDFLARE_API_TOKEN="$(sed -nE 's/^oauth_token = "([^"]+)".*/\1/p' "$TOKEN_FILE")"
  export CLOUDFLARE_API_TOKEN
fi
wrangler deploy

echo "Done. Live at https://digital3.com.au/"
