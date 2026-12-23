#!/bin/sh
# Removes the Countersign systemd service and /opt/countersign.
# Keeps /etc/countersign (API key, token) and /var/lib/countersign (knowledge base)
# unless you pass --remove-data.
set -eu
[ "$(id -u)" -eq 0 ] || { echo "ERROR: run as root (sudo)" >&2; exit 1; }
REMOVE_DATA=0
[ "${1:-}" = "--remove-data" ] && REMOVE_DATA=1

systemctl disable --now countersign 2>/dev/null || true
rm -f /etc/systemd/system/countersign.service
systemctl daemon-reload
rm -rf /opt/countersign
echo "Removed the countersign service and /opt/countersign."
if [ "$REMOVE_DATA" -eq 1 ]; then
  rm -rf /etc/countersign /var/lib/countersign
  if id countersign >/dev/null 2>&1; then userdel countersign; fi
  echo "Removed /etc/countersign, /var/lib/countersign and the countersign user."
else
  echo "Kept /etc/countersign and /var/lib/countersign. Pass --remove-data to delete them."
fi
