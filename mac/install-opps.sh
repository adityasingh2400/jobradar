#!/bin/bash
# Installs the opportunity radar as a LaunchAgent: every 10 minutes, and once at login. A run missed while the Mac
# slept happens on waking. Uninstall: launchctl bootout gui/$(id -u)/com.jobradar.opps; rm the plist below.
set -euo pipefail
LABEL="com.jobradar.opps"
APP="$(cd "$(dirname "$0")/.." && pwd -P)"
LOG="$HOME/Library/Logs/jobradar-opps.log"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
NODE="$(command -v node)"; NODE="$(cd "$(dirname "$NODE")" && pwd -P)/$(basename "$NODE")"
DIRS="$(dirname "$NODE")"
for b in gh claude; do p="$(type -aP "$b" | grep -v cmux | head -1 || true)"; [ -n "$p" ] && DIRS="$DIRS:$(dirname "$p")" || echo "warning: $b not found" >&2; done
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$APP/radar/opps/run.mjs</string><string>auto</string></array>
  <key>WorkingDirectory</key><string>$HOME/.jobradar</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$DIRS:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string><key>HOME</key><string>$HOME</string></dict>
  <key>StartInterval</key><integer>600</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$LOG</string><key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
EOF
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
for _ in $(seq 1 20); do launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || break; sleep 0.5; done
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed $LABEL, every 10 minutes. Log: $LOG"
