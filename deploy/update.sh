#!/usr/bin/env bash
# Wird von tombola-update.service als root gestartet, ausgelöst durch den
# Update-Knopf im Admin (Auftragsdatei /var/lib/tombola/update.request).
# Holt die neueste Version aus Git und führt install.sh erneut aus.
set -uo pipefail

DATA_DIR=/var/lib/tombola
LOG="$DATA_DIR/update.log"
STATUS="$DATA_DIR/update.status"
set -a; . /etc/tombola/tombola.env; set +a
SRC="${SOURCE_DIR:-/root/schul-tombola}"

rm -f "$DATA_DIR/update.request"
echo "running $(date -Is)" > "$STATUS"
exec >"$LOG" 2>&1
echo "=== Update gestartet $(date '+%d.%m.%Y %H:%M:%S') ==="
echo "Quelle: $SRC"

if [ ! -d "$SRC/.git" ]; then
  echo "FEHLER: $SRC ist kein Git-Checkout. Einmalig per 'git clone' neu einrichten (siehe README)."
  echo "failed $(date -Is)" > "$STATUS"; exit 1
fi

if git -C "$SRC" pull --ff-only && bash "$SRC/deploy/install.sh"; then
  echo "=== Update erfolgreich $(date '+%d.%m.%Y %H:%M:%S') ==="
  echo "ok $(date -Is)" > "$STATUS"
else
  echo "=== Update FEHLGESCHLAGEN ==="
  echo "failed $(date -Is)" > "$STATUS"
  exit 1
fi
