#!/bin/bash
# Build the macOS app: web editor first, then the Swift shell around it.
#
#   ./build-app.sh              build Pica.app (ad-hoc signed) into .build
#   ./build-app.sh --install    also copy it to /Applications
#   ./build-app.sh --check <script.fdx>   build the wrapcheck tool and run it on a script
#
# PICA_MARKETING_VERSION and PICA_BUILD_NUMBER, when set (release-app.sh sets
# both), override the version and build number in project.yml.
# PICA_DISTRIBUTION=1 (set by release-app.sh for signed releases) turns the
# Sparkle updater on; every other build leaves it off.
set -euo pipefail
cd "$(dirname "$0")"

echo "==> Building the web editor..."
(cd ../client && npx vite build --logLevel warn)
rm -rf web && cp -R ../client/dist web

echo "==> Generating the Xcode project..."
xcodegen generate --quiet

DERIVED=".build"
PKG_CACHE_ARGS=()
if [ -d "$DERIVED/PackageCache" ]; then
    PKG_CACHE_ARGS=(-packageCachePath "$(pwd)/$DERIVED/PackageCache")
fi
if [ "${1:-}" = "--check" ]; then
    xcodebuild -project Pica.xcodeproj -scheme wrapcheck -configuration Debug -derivedDataPath "$DERIVED" ${PKG_CACHE_ARGS[@]+"${PKG_CACHE_ARGS[@]}"} build CODE_SIGN_IDENTITY="-" -quiet
    "$DERIVED/Build/Products/Debug/wrapcheck" "$(pwd)/web" "$2"
    exit $?
fi

VERSION_SETTINGS=()
[ -n "${PICA_MARKETING_VERSION:-}" ] && VERSION_SETTINGS+=("MARKETING_VERSION=$PICA_MARKETING_VERSION")
[ -n "${PICA_BUILD_NUMBER:-}" ] && VERSION_SETTINGS+=("CURRENT_PROJECT_VERSION=$PICA_BUILD_NUMBER")
[ "${PICA_DISTRIBUTION:-}" = "1" ] && VERSION_SETTINGS+=("PICA_UPDATES_ENABLED=YES")

# Ad-hoc signing gives the app and the embedded Sparkle.framework different
# signatures, which the hardened runtime's library validation refuses to load.
# release-app.sh re-signs everything with the Developer ID and --options runtime.
echo "==> Building Pica.app..."
xcodebuild -project Pica.xcodeproj -scheme Pica -configuration Release -derivedDataPath "$DERIVED" ${PKG_CACHE_ARGS[@]+"${PKG_CACHE_ARGS[@]}"} build \
    CODE_SIGN_IDENTITY="-" ENABLE_HARDENED_RUNTIME=NO \
    "PICA_SERVICE_URL=${PICA_SERVICE_URL:-}" \
    ${VERSION_SETTINGS[@]+"${VERSION_SETTINGS[@]}"} -quiet
APP="$DERIVED/Build/Products/Release/Pica.app"
echo "==> Built $APP"
if [ "${1:-}" = "--install" ]; then
    rm -rf "/Applications/Pica.app"
    cp -R "$APP" /Applications/
    echo "==> Installed to /Applications/Pica.app"
fi
