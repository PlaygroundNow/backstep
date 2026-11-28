#!/bin/sh
# Makes Backstep.icns, the app's icon, from the logo, web/images/backstep.svg, at each size macOS asks
# for, drawn by AppKit with its transparency, by render-icon.swift, so it needs nothing but macOS.
# Run it after changing the logo; build.sh copies the result.
set -e
cd "$(dirname "$0")"
work="$(mktemp -d)"
mkdir "$work/Backstep.iconset"
for size in 16 32 128 256 512; do
  swift render-icon.swift ../../web/images/backstep.svg "$work/Backstep.iconset/icon_${size}x${size}.png" "$size"
  swift render-icon.swift ../../web/images/backstep.svg "$work/Backstep.iconset/icon_${size}x${size}@2x.png" "$((size * 2))"
done
iconutil -c icns "$work/Backstep.iconset" -o Backstep.icns
rm -rf "$work"
echo "made Backstep.icns"
