#!/bin/bash
# Builds Redactor.app next to this script. Run: ./build.sh  then: open Redactor.app
set -euo pipefail
cd "$(dirname "$0")"

APP=Redactor.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"

xcrun swiftc -O -swift-version 5 main.swift -o "$APP/Contents/MacOS/Redactor" -framework Cocoa -framework Carbon

cat > "$APP/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Redactor</string>
  <key>CFBundleIdentifier</key><string>local.redactor</string>
  <key>CFBundleExecutable</key><string>Redactor</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
EOF

codesign --force -s - "$APP"
echo "Built $(pwd)/$APP"
