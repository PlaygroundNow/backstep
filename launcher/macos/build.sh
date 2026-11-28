#!/bin/sh
# Makes build/Backstep.app: the browser, a Dock app, with Backstep Service inside it as a login
# item, at Contents/Library/LoginItems/: the launcher's host, its LaunchAgent, which Desktop.Login
# registers, and a copy of the core, the launcher and the web renderer, which it runs until it's
# pointed at a folder of its own, e.g. this repo, with --source or "Use Source Folder…".
set -e
cd "$(dirname "$0")"
repo="$(cd ../.. && pwd)"

# npm from nvm when it isn't on the PATH, e.g. when the menu's Rebuild and Restart runs this,
# since only an interactive shell loads nvm
if ! command -v npm >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  . "$HOME/.nvm/nvm.sh"
fi
(cd "$repo" && npm run bundle)
swift build -c release

app=build/Backstep.app
service="$app/Contents/Library/LoginItems/Backstep Service.app"
rm -rf "$app"

# the browser: its fonts, for the themes that name them
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp .build/release/BackstepBrowser "$app/Contents/MacOS/Backstep"
cp Browser.plist "$app/Contents/Info.plist"
cp -R "$repo/web/fonts" "$app/Contents/Resources/fonts"
cp Backstep.icns "$app/Contents/Resources/Backstep.icns"

# the service: the runtime, and the source it starts from
mkdir -p "$service/Contents/MacOS" "$service/Contents/Library/LaunchAgents" "$service/Contents/Resources/source/launcher"
cp .build/release/BackstepService "$service/Contents/MacOS/BackstepService"
cp Service.plist "$service/Contents/Info.plist"
cp dev.backstep.launcher.plist "$service/Contents/Library/LaunchAgents/"
cp "$repo/swift/Sources/Backstep/Resources/runtime.js" "$service/Contents/Resources/runtime.js"
cp -R "$repo/core" "$service/Contents/Resources/source/core"
cp "$repo"/launcher/*.kdl "$service/Contents/Resources/source/launcher/"
cp -R "$repo/web" "$service/Contents/Resources/source/web"

# signed by a lasting identity, so macOS keeps what it's allowed, e.g. its Documents folder and its
# login item, across rebuilds, which an ad-hoc signature, new each build, doesn't: SIGNING_IDENTITY,
# else the Apple Development identity in git's user.name, else any, else ad-hoc
identity="${SIGNING_IDENTITY:-}"
if [ -z "$identity" ]; then
  identities=$(security find-identity -v -p codesigning | sed -n 's/.*"\(Apple Development: .*\)"/\1/p')
  name=$(git -C "$repo" config user.name || true)
  identity=$(echo "$identities" | grep -F "${name:-none}" | head -1)
  [ -n "$identity" ] || identity=$(echo "$identities" | head -1)
fi
# the service with allow-jit, or JavaScriptCore runs the runtime in its interpreter only, about 5x
# slower; then the browser around it
codesign --force --sign "${identity:--}" --entitlements Backstep.entitlements "$service"
codesign --force --sign "${identity:--}" "$app"
echo "built $app, signed by ${identity:-ad hoc}"
