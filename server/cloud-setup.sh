#!/bin/bash
# Installs or updates APC Smart Engineering on an Ubuntu cloud server (Oracle Cloud Always Free, Google Cloud e2-micro, ...).
# Run as root from the uploaded folder, which holds app/, server/ and, the first time only, data/.
#   sudo bash server/cloud-setup.sh
# Program: /opt/apc   Data: /var/lib/apc (an existing data folder is never replaced)   Address: https://<ip-with-dashes>.sslip.io
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
[ -f "$SRC/server/server.js" ] && [ -d "$SRC/app" ] || { echo "app/ and server/ not found next to this script."; exit 1; }
export DEBIAN_FRONTEND=noninteractive
mkdir -p /etc/apt/apt.conf.d && echo 'DPkg::Lock::Timeout "900";' > /etc/apt/apt.conf.d/90apc-lock   # wait for the server's own updates on first boot
FIRST="${APC_FIRST_PASSWORD:-}"; [[ "$FIRST" =~ ^[A-Za-z0-9-]{8,40}$ ]] || FIRST=""

echo "== 1/5 Node.js"
need_node=1
if command -v node >/dev/null; then node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' && need_node=0; fi
if [ $need_node = 1 ]; then
  case "$(uname -m)" in x86_64) A=x64;; aarch64|arm64) A=arm64;; *) echo "Unsupported processor $(uname -m)"; exit 1;; esac
  apt-get update -qq && apt-get install -y -qq curl xz-utils ca-certificates >/dev/null
  F=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep -o "node-v[0-9.]*-linux-$A.tar.xz" | head -1)
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/$F" -o /tmp/node.tar.xz
  curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep " $F\$" | sed "s|$F|/tmp/node.tar.xz|" | sha256sum -c -
  tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 && rm /tmp/node.tar.xz
fi
node -v

echo "== 2/5 Program and data"
id apc >/dev/null 2>&1 || useradd --system --home /var/lib/apc --shell /usr/sbin/nologin apc
mkdir -p /opt/apc /var/lib/apc
rm -rf /opt/apc/app /opt/apc/server
cp -R "$SRC/app" "$SRC/server" /opt/apc/
if [ -d "$SRC/data" ]; then
  if [ -f /var/lib/apc/apc.db ] && [ "${1:-}" = replace-data ]; then
    OLD="/var/lib/apc-before-$(date +%Y%m%d-%H%M%S)"; systemctl stop apc 2>/dev/null || true
    mv /var/lib/apc "$OLD" && mkdir -p /var/lib/apc; echo "   The server's earlier data is kept in $OLD"
  fi
  if [ -f /var/lib/apc/apc.db ]; then echo "   The server already has data: it is kept, the uploaded data is not used."
  else cp -R "$SRC/data/." /var/lib/apc/; echo "   Your data was copied to the server."; fi
fi
NEWDB=0; [ -f /var/lib/apc/apc.db ] || NEWDB=1
rm -f /var/lib/apc/apc.db-shm
chown -R apc:apc /var/lib/apc

echo "== 3/5 Service (starts by itself, also after a restart)"
cat >/etc/systemd/system/apc.service <<EOF
[Unit]
Description=APC Smart Engineering
After=network.target
[Service]
User=apc
WorkingDirectory=/opt/apc
Environment=HOST=127.0.0.1 PORT=8080 NO_BROWSER=1 TRUST_PROXY=1 APC_DATA=/var/lib/apc
$( [ $NEWDB = 1 ] && [ -n "$FIRST" ] && echo "Environment=APC_FIRST_PASSWORD=$FIRST" )
ExecStart=$(command -v node) /opt/apc/server/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/apc
ProtectHome=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload && systemctl enable --now apc && systemctl restart apc

echo "== 4/5 Secure address (https)"
IP=$(curl -fsS -4 https://api.ipify.org || curl -fsS -4 https://ifconfig.me)
SITE="${IP//./-}.sslip.io"
if ! command -v caddy >/dev/null; then
  apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https gnupg curl >/dev/null
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy >/dev/null
fi
mkdir -p /etc/caddy
cat >/etc/caddy/Caddyfile <<EOF
http:// {
	redir https://$SITE{uri}
}
$SITE {
	encode gzip
	request_body {
		max_size 60MB
	}
	header Strict-Transport-Security "max-age=31536000"
	reverse_proxy 127.0.0.1:8080
}
EOF
systemctl enable caddy >/dev/null 2>&1; systemctl reload caddy 2>/dev/null || systemctl restart caddy

echo "== 5/5 Firewall (ports 80 and 443)"
for P in 80 443; do iptables -C INPUT -p tcp --dport $P -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport $P -j ACCEPT; done
command -v netfilter-persistent >/dev/null && netfilter-persistent save >/dev/null 2>&1 || true
command -v ufw >/dev/null && ufw status | grep -q active && { ufw allow 80/tcp; ufw allow 443/tcp; } || true

if [ -n "${APC_SOURCE:-}" ]; then echo "$APC_SOURCE" > /etc/apc-source; fi
if [ -f /etc/apc-source ]; then
  echo "== Automatic updates (every night, from $(cat /etc/apc-source))"
  install -m 755 /opt/apc/server/cloud-update.sh /usr/local/sbin/apc-update
  (cd "$SRC" && find app server -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum) > /var/lib/apc-version
  cat >/etc/systemd/system/apc-update.service <<EOF
[Unit]
Description=Update APC Smart Engineering
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/apc-update
EOF
  cat >/etc/systemd/system/apc-update.timer <<EOF
[Unit]
Description=Update APC Smart Engineering every night
[Timer]
OnCalendar=*-*-* 00:30:00 UTC
RandomizedDelaySec=20m
Persistent=true
[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload && systemctl enable --now apc-update.timer
fi

sleep 3
systemctl is-active --quiet apc && echo "   Program: running" || { echo "   Program did not start:"; journalctl -u apc -n 20 --no-pager; exit 1; }
echo ""
echo "  =============================================================="
echo "   APC Smart Engineering is online:"
echo "      https://$SITE"
echo "   (the first opening can take up to a minute while the secure certificate is made)"
echo "  =============================================================="
T=$(journalctl -u apc --no-pager -n 40 | grep -i "temporary password" || true); [ -n "$T" ] && echo "$T"
exit 0
