#!/bin/sh
# Installs Countersign (web app + answer engine) as a systemd service.
#
#   sudo ./linux/install.sh                          local only: http://127.0.0.1:8790
#   sudo ./linux/install.sh --listen 0.0.0.0         for a team: generates a team token
#   sudo ANTHROPIC_API_KEY=sk-ant-... ./linux/install.sh
#   sudo ./linux/install.sh --provider gemini        Google Gemini (GEMINI_API_KEY)
#
# Options: --provider claude|gemini  --listen ADDR  --port N  --model NAME  --token TOKEN
# Program files go to /opt/countersign, settings (API key, token) to
# /etc/countersign/countersign.env (root:countersign 0640), the knowledge base to
# /var/lib/countersign. Re-running upgrades in place and keeps settings it is not given.
# Needs Node.js 18 or later and systemd.
set -eu
# files this script creates may hold the API key or the token until they are placed
umask 077

LISTEN=127.0.0.1 PORT=8790 MODEL='' TOKEN='' PROVIDER=''
while [ $# -gt 0 ]; do
  case "$1" in
    --provider) PROVIDER=$2; shift 2 ;;
    --listen) LISTEN=$2; shift 2 ;;
    --port) PORT=$2; shift 2 ;;
    --model) MODEL=$2; shift 2 ;;
    --token) TOKEN=$2; shift 2 ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

fail() { echo "ERROR: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || fail "run as root (sudo)"
command -v systemctl >/dev/null 2>&1 || fail "systemd is required"
case "$PROVIDER" in ''|claude|gemini) ;; *) fail "--provider must be claude or gemini" ;; esac
case "$PORT" in ''|*[!0-9]*) fail "--port must be a number" ;; esac
if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then fail "--port must be from 1 to 65535"; fi
# settings are KEY=VALUE lines: a space or line break in a value would break or add a setting
no_blanks() { case "$2" in *[[:space:][:cntrl:]]*) fail "$1 must not contain spaces, tabs or line breaks" ;; esac; }
no_blanks --listen "$LISTEN"
no_blanks --model "$MODEL"
no_blanks --token "$TOKEN"
NODE=$(command -v node || true)
if [ -z "$NODE" ]; then
  if command -v apt-get >/dev/null 2>&1; then HOW='apt-get install -y nodejs'
  elif command -v dnf >/dev/null 2>&1; then HOW='dnf install -y nodejs'
  elif command -v zypper >/dev/null 2>&1; then HOW='zypper install -y nodejs'
  elif command -v pacman >/dev/null 2>&1; then HOW='pacman -S --noconfirm nodejs'
  else HOW='see https://nodejs.org'; fi
  fail "Node.js 18 or later is required and was not found. Install it first: $HOW"
fi
NODE=$(readlink -f "$NODE")
# the path goes into the unit file through sed, and systemd reads % and spaces specially
case "$NODE" in *[!A-Za-z0-9/._+@-]*) fail "Node.js is at '$NODE'; install it under a path without spaces or symbols" ;; esac
[ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -ge 18 ] || fail "Node.js 18 or later is required; found $("$NODE" -v)"

SRC=$(cd "$(dirname "$0")/.." && pwd)
for f in index.html engine.js server.js linux/countersign.service; do
  [ -f "$SRC/$f" ] || fail "$f is missing from $SRC"
done

id countersign >/dev/null 2>&1 ||
  useradd --system --user-group --home-dir /var/lib/countersign --no-create-home --shell /usr/sbin/nologin countersign

systemctl stop countersign 2>/dev/null || true
install -d -m 0755 /opt/countersign
for f in index.html engine.js server.js LICENSE; do
  [ -f "$SRC/$f" ] && install -m 0644 "$SRC/$f" /opt/countersign/
done
# The page's libraries, checked against their SHA-384, go beside the program, so people who
# open Countersign need no access to a CDN. A copy in the download itself is used first.
install -d -m 0755 /opt/countersign/lib
if [ -d "$SRC/lib" ]; then find "$SRC/lib" -maxdepth 1 -type f -exec install -m 0644 {} /opt/countersign/lib/ \;; fi
LIB_DIR=/opt/countersign/lib "$NODE" /opt/countersign/server.js --fetch-libs ||
  echo "Some page libraries could not be fetched, so browsers will ask the CDNs for them." >&2
chmod 0644 /opt/countersign/lib/* 2>/dev/null || true
install -d -m 0750 -o countersign -g countersign /var/lib/countersign /var/lib/countersign/kb
install -d -m 0750 -o root -g countersign /etc/countersign

ENV=/etc/countersign/countersign.env
# every intermediate copy of the settings stays in one private directory, removed on any exit
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"; [ -t 0 ] && stty echo 2>/dev/null; true' EXIT
trap 'exit 130' HUP INT TERM
TMP="$WORK/env"
: > "$TMP"
if [ -f "$ENV" ]; then grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$ENV" > "$TMP" || true; fi
set_var() {   # replace or add KEY=VALUE in the settings being built
  grep -v "^$1=" "$TMP" > "$TMP.new" || true
  printf '%s=%s\n' "$1" "$2" >> "$TMP.new"
  mv "$TMP.new" "$TMP"
}
get_var() { sed -n "s/^$1=//p" "$TMP" | tail -n 1; }
set_var HOST "$LISTEN"
set_var PORT "$PORT"
set_var KB_DIR /var/lib/countersign/kb
set_var DATA_FILE /var/lib/countersign/countersign-data.json
set_var LIB_DIR /opt/countersign/lib
# a model name belongs to one provider: switching without --model falls back to the new default
PREVIOUS=$(get_var PROVIDER); PREVIOUS=${PREVIOUS:-claude}
if [ -n "$PROVIDER" ] && [ "$PROVIDER" != "$PREVIOUS" ]; then
  grep -v "^MODEL=" "$TMP" > "$TMP.new" || true; mv "$TMP.new" "$TMP"
fi
PROVIDER=${PROVIDER:-$PREVIOUS}
set_var PROVIDER "$PROVIDER"
if [ "$PROVIDER" = gemini ]; then KEY_VAR=GEMINI_API_KEY KEY_NAME=Gemini; else KEY_VAR=ANTHROPIC_API_KEY KEY_NAME=Anthropic; fi
if [ -n "$MODEL" ]; then set_var MODEL "$MODEL"; fi
[ -n "$TOKEN" ] && set_var COUNTERSIGN_TOKEN "$TOKEN"
case "$LISTEN" in 127.*|::1|localhost) LOOPBACK=1 ;; *) LOOPBACK=0 ;; esac
NEW_TOKEN=0
if [ "$LOOPBACK" -eq 0 ] && [ -z "$(get_var COUNTERSIGN_TOKEN)" ]; then
  set_var COUNTERSIGN_TOKEN "$("$NODE" -e 'process.stdout.write(require("crypto").randomBytes(24).toString("base64url"))')"
  NEW_TOKEN=1
fi
GIVEN_KEY=$(printenv "$KEY_VAR" || true)
if [ -n "$GIVEN_KEY" ]; then
  no_blanks "$KEY_VAR" "$GIVEN_KEY"
  set_var "$KEY_VAR" "$GIVEN_KEY"
elif [ -z "$(get_var "$KEY_VAR")" ] && [ -t 0 ]; then
  printf '%s API key (input hidden; Enter to add it later): ' "$KEY_NAME"
  stty -echo; read -r KEY || KEY=; stty echo; echo
  no_blanks "The API key" "$KEY"
  [ -n "$KEY" ] && set_var "$KEY_VAR" "$KEY"
  KEY=
fi
GIVEN_KEY=
{ echo "# Countersign service settings. After editing: systemctl restart countersign"; cat "$TMP"; } > "$TMP.out"
install -m 0640 -o root -g countersign "$TMP.out" "$ENV"

sed "s#@NODE@#$NODE#" "$SRC/linux/countersign.service" > /etc/systemd/system/countersign.service
chmod 0644 /etc/systemd/system/countersign.service
systemctl daemon-reload
systemctl enable --quiet --now countersign

case "$LISTEN" in 0.0.0.0|::) PROBE=127.0.0.1 SHOWN="<this host>" ;; *:*) PROBE="[$LISTEN]" SHOWN=$PROBE ;; *) PROBE=$LISTEN SHOWN=$LISTEN ;; esac
i=0
until "$NODE" -e "require('http').get('http://$PROBE:$PORT/health', r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))" 2>/dev/null; do
  i=$((i + 1))
  [ "$i" -lt 20 ] || fail "the service did not answer on port $PORT; see: journalctl -u countersign"
  sleep 0.5
done

echo
echo "Countersign is running: http://$SHOWN:$PORT"
echo "  Service:    countersign (systemctl status countersign, journalctl -u countersign)"
echo "  Provider:   $PROVIDER"
echo "  Settings:   $ENV"
echo "  Knowledge:  /var/lib/countersign/kb"
[ -n "$(get_var "$KEY_VAR")" ] || echo "  No API key yet: add $KEY_VAR to $ENV, then systemctl restart countersign"
if [ -n "$(get_var COUNTERSIGN_TOKEN)" ]; then
  echo "  Team token: in $ENV (COUNTERSIGN_TOKEN). Each user enters it once per session in Settings."
  [ "$NEW_TOKEN" -eq 1 ] && echo "              A new token was generated for this install."
fi
[ "$LOOPBACK" -eq 1 ] || echo "  Open TCP $PORT in your firewall if needed, and put HTTPS in front of it (see ENGINE.md)."
