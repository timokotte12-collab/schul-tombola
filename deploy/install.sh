#!/usr/bin/env bash
# Schul-Tombola – Installation in einem frischen Debian 12/13 LXC (als root ausführen)
#   bash deploy/install.sh            -> App auf Port 3000
#   WITH_NGINX=1 bash deploy/install.sh -> zusätzlich Nginx auf Port 80
set -euo pipefail

APP_DIR=/opt/tombola
DATA_DIR=/var/lib/tombola
ENV_FILE=/etc/tombola/tombola.env
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"

[ "$(id -u)" -eq 0 ] || { echo "Bitte als root ausführen."; exit 1; }

echo "==> Pakete installieren"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg build-essential python3 tzdata rsync git >/dev/null

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "==> Node.js 22 LTS (NodeSource) installieren"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
echo "    Node $(node -v)"

echo "==> Benutzer & Verzeichnisse"
id tombola >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin tombola
mkdir -p "$APP_DIR" "$DATA_DIR/uploads" /etc/tombola
rsync -a --delete --exclude node_modules --exclude data --exclude .git "$SRC_DIR/" "$APP_DIR/"

echo "==> Abhängigkeiten"
cd "$APP_DIR"
npm install --omit=dev --no-audit --no-fund
# Falls npm Install-Skripte blockiert hat: natives SQLite-Modul nachbauen
node -e "require('better-sqlite3')" 2>/dev/null || npm rebuild better-sqlite3 --build-from-source
node -e "require('better-sqlite3')"

# Version für den Update-Knopf im Admin festhalten
if [ -d "$SRC_DIR/.git" ]; then
  git -C "$SRC_DIR" log -1 --format='%H %cI' > "$APP_DIR/VERSION" 2>/dev/null || true
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "==> Konfiguration erzeugen ($ENV_FILE)"
  ADMIN_PIN=$(shuf -i 100000-999999 -n 1)
  STAND_PIN=$(shuf -i 1000-9999 -n 1)
  cat > "$ENV_FILE" <<EOF
PORT=3000
HOST=0.0.0.0
DATA_DIR=$DATA_DIR
TZ=Europe/Berlin
NODE_ENV=production
# Nur beim allerersten Start übernommen, danach im Admin änderbar:
ADMIN_PIN=$ADMIN_PIN
STAND_PIN=$STAND_PIN
EOF
  chmod 640 "$ENV_FILE"
  NEW_PINS=1
fi
# Quellordner + GitHub-Repo für den Update-Knopf (einfügen oder aktualisieren)
set_env() { grep -q "^$1=" "$ENV_FILE" && sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE" || echo "$1=$2" >> "$ENV_FILE"; }
set_env SOURCE_DIR "$SRC_DIR"
if [ -d "$SRC_DIR/.git" ]; then
  REPO=$(git -C "$SRC_DIR" remote get-url origin 2>/dev/null | sed -E 's#^.*github\.com[:/]([^/]+/[^/.]+)(\.git)?/?$#\1#')
  [ -n "$REPO" ] && set_env UPDATE_REPO "$REPO"
  set_env UPDATE_BRANCH "$(git -C "$SRC_DIR" rev-parse --abbrev-ref HEAD)"
fi
chown -R tombola:tombola "$DATA_DIR"
chown root:tombola "$ENV_FILE"

# CLI-Helfer: tombola-cli set-pin admin 123456
cat > /usr/local/bin/tombola-cli <<'EOF'
#!/usr/bin/env bash
set -a; . /etc/tombola/tombola.env; set +a
exec sudo -E -u tombola /usr/bin/node /opt/tombola/server/cli.js "$@"
EOF
chmod 755 /usr/local/bin/tombola-cli
command -v sudo >/dev/null || apt-get install -y -qq sudo >/dev/null

echo "==> systemd-Dienst"
install -m 644 "$APP_DIR/deploy/tombola.service" /etc/systemd/system/tombola.service
systemctl daemon-reload
systemctl enable --now tombola

echo "==> Update-Knopf (systemd path unit)"
install -m 755 "$APP_DIR/deploy/update.sh" /usr/local/sbin/tombola-update
install -m 644 "$APP_DIR/deploy/tombola-update.service" /etc/systemd/system/tombola-update.service
install -m 644 "$APP_DIR/deploy/tombola-update.path" /etc/systemd/system/tombola-update.path
systemctl daemon-reload
systemctl enable --now tombola-update.path >/dev/null 2>&1 || true

systemctl restart tombola

# Bei Updates die vorhandene Nginx-Konfiguration mit aktualisieren
if [ "${WITH_NGINX:-0}" = "1" ] || [ -f /etc/nginx/sites-available/tombola ]; then
  echo "==> Nginx"
  apt-get install -y -qq nginx >/dev/null
  install -m 644 "$APP_DIR/deploy/nginx-tombola.conf" /etc/nginx/sites-available/tombola
  ln -sf /etc/nginx/sites-available/tombola /etc/nginx/sites-enabled/tombola
  rm -f /etc/nginx/sites-enabled/default
  sed -i 's/^HOST=.*/HOST=127.0.0.1/' "$ENV_FILE"
  systemctl restart tombola
  nginx -t && systemctl reload nginx
fi

IP=$(hostname -I | awk '{print $1}')
PORT_INFO=$([ "${WITH_NGINX:-0}" = "1" ] && echo "" || echo ":3000")
echo
echo "Fertig. Status: systemctl status tombola"
echo "  Ausgabe: http://$IP$PORT_INFO/stand"
echo "  Admin:   http://$IP$PORT_INFO/admin"
echo "  Beamer:  http://$IP$PORT_INFO/display"
if [ "${NEW_PINS:-0}" = "1" ]; then
  echo
  echo "  Admin-PIN: $ADMIN_PIN"
  echo "  Stand-PIN: $STAND_PIN"
  echo "  (Bitte notieren – änderbar im Admin unter Einstellungen.)"
fi
