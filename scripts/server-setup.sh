#!/usr/bin/env bash
set -euo pipefail

# server-setup.sh — One-time setup for the game server.
# Usage: curl -fsSL https://raw.githubusercontent.com/exploded/game/master/scripts/server-setup.sh | sudo bash

APP_DIR="/var/www/game"
SERVICE="game"
DEPLOY_USER="deploy"

echo "=== game server setup ==="

# Create app directory.
mkdir -p "$APP_DIR"

# The deploy user and its SSH key are shared by every app on this box and set
# up once for the server, not per app. The key is the DEPLOY_SSH_KEY secret.
if ! id "$DEPLOY_USER" &>/dev/null; then
    echo "ERROR: user '$DEPLOY_USER' doesn't exist. Set up the shared deploy user first."
    exit 1
fi

# Create .env file if it doesn't exist.
if [ ! -f "$APP_DIR/.env" ]; then
    cat > "$APP_DIR/.env" <<'ENVEOF'
BASE_URL=https://investorproject.au
SES_ACCESS_KEY_ID=
SES_SECRET_ACCESS_KEY=
SES_REGION=ap-southeast-2
MAIL_FROM=The Investor Project <hello@investorproject.au>
MAIL_REPLY_TO=info@consortiumpw.com.au
NEWS_SENDER=
RISK_CLIENT_EMAIL=Consortium Private Wealth <info@consortiumpw.com.au>
ADMIN_EMAIL=
PORT=8888
PROD=1
TWELVEDATA_API_KEY=
BACKUP_S3_BUCKET=thewealthlab-backups
BACKUP_AWS_ACCESS_KEY_ID=
BACKUP_AWS_SECRET_ACCESS_KEY=
MONITOR_URL=https://monitor.mchugh.au
MONITOR_API_KEY=
YOUTUBE_API_KEY=
ANTHROPIC_API_KEY=
LEARN_DISCLAIMER=
ENVEOF
    chmod 600 "$APP_DIR/.env"
    echo "Created $APP_DIR/.env — edit with your credentials."
fi

# Install deploy script.
if [ -f /tmp/game-deploy/deploy-game ]; then
    cp /tmp/game-deploy/deploy-game /usr/local/bin/deploy-game
else
    curl -fsSL https://raw.githubusercontent.com/exploded/game/master/scripts/deploy-game -o /usr/local/bin/deploy-game
fi
chmod +x /usr/local/bin/deploy-game

# Create systemd service.
cat > /etc/systemd/system/$SERVICE.service <<EOF
[Unit]
Description=The Investor Project
After=network.target

[Service]
Type=simple
User=www-data
Group=www-data
WorkingDirectory=$APP_DIR
ExecStart=$APP_DIR/game
EnvironmentFile=$APP_DIR/.env
Restart=on-failure
RestartSec=5

# Security hardening
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
EOF

# Capacity limits, as deploy-game writes them on every deploy. Why these
# values: docs/capacity.md.
mkdir -p /etc/systemd/system/$SERVICE.service.d
cat > /etc/systemd/system/$SERVICE.service.d/limits.conf <<'LIMITS'
# Written by /usr/local/bin/deploy-game (scripts/deploy-game in the repo).
# Why these values: docs/capacity.md.
[Service]
MemoryHigh=512M
MemoryMax=768M
CPUQuota=150%
Environment=GOMEMLIMIT=400MiB
LIMITS

# File permissions, as deploy-game writes them on every deploy: game.db, its
# -wal and -shm, and backup snapshots are readable by www-data only.
cat > /etc/systemd/system/$SERVICE.service.d/hardening.conf <<'HARDENING'
# Written by /usr/local/bin/deploy-game (scripts/deploy-game in the repo).
# Files the app creates (game.db, its -wal and -shm, backup snapshots) are
# readable by the service user only.
[Service]
UMask=0077
HARDENING

systemctl daemon-reload
systemctl enable "$SERVICE"

# Sudoers for deploy user.
cat > /etc/sudoers.d/game <<EOF
$DEPLOY_USER ALL=(ALL) NOPASSWD: /usr/local/bin/deploy-game
$DEPLOY_USER ALL=(ALL) NOPASSWD: /usr/bin/systemctl stop $SERVICE
EOF
chmod 440 /etc/sudoers.d/game

chown -R www-data:www-data "$APP_DIR"

# Caddy site block. Caddy (shared by every app on this box) handles TLS, so
# print the block for the Caddyfile rather than editing it here.
echo ""
echo "[note] Add this block to /etc/caddy/Caddyfile, then run: sudo systemctl reload caddy"
cat <<'CADDY'

investorproject.au {
	import access_log
	reverse_proxy 127.0.0.1:8888 {
		header_up X-Forwarded-For {client_ip}
		import go_proxy
	}
}

# The old name (until 9 November 2026), and www. 308 keeps the method, so old
# sign-in, invite and API links still land.
thewealthlab.au, www.investorproject.au {
	redir https://investorproject.au{uri} 308
}

CADDY

echo "=== setup complete ==="
echo ""
echo "Next steps:"
echo "  1. Edit $APP_DIR/.env with your credentials (copy MONITOR_API_KEY from another app's .env)"
echo "  2. Add the Caddy block above, then: sudo systemctl reload caddy"
echo "  3. Make sure the GitHub repo has the DEPLOY_HOST, DEPLOY_USER, DEPLOY_PORT (2222)"
echo "     and DEPLOY_SSH_KEY Actions secrets, then push to master to deploy"
echo "  4. Point the monitor uptime check at https://investorproject.au/health"
