#!/bin/bash
# Sets up Postgres for Fidma inside a fresh Debian 13 LXC (fidma-db).
# Run as root in that container:  bash fidma-db-setup.sh <fidma address>
# where <fidma address> is the Fidma container's IP (only it may connect).
# Prints the FIDMA_DATABASE_URL for /etc/fidma/fidma.env on the host.
# Safe to run again: it keeps the role's password unless --new-password.
set -euo pipefail

app_ip=${1:?usage: fidma-db-setup.sh <fidma container IP> [--new-password]}
new_pw=0
[ "${2:-}" = "--new-password" ] && new_pw=1

apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -y -q postgresql unattended-upgrades
ver=$(ls /etc/postgresql | sort -V | tail -n1)
conf=/etc/postgresql/$ver/main
systemctl enable --now postgresql

psql_() { su postgres -c "psql -v ON_ERROR_STOP=1 -qtA $*"; }
pw=
if [ "$(psql_ "-c \"SELECT 1 FROM pg_roles WHERE rolname = 'fidma'\"")" != 1 ]; then
  pw=$(head -c 512 /dev/urandom | tr -dc 'A-Za-z0-9' | cut -c1-32)
  psql_ "-c \"CREATE ROLE fidma LOGIN PASSWORD '$pw'\""
elif [ "$new_pw" = 1 ]; then
  pw=$(head -c 512 /dev/urandom | tr -dc 'A-Za-z0-9' | cut -c1-32)
  psql_ "-c \"ALTER ROLE fidma PASSWORD '$pw'\""
fi
if [ "$(psql_ "-c \"SELECT 1 FROM pg_database WHERE datname = 'fidma'\"")" != 1 ]; then
  su postgres -c "createdb -O fidma fidma"
fi

# Listen on the network, and let only the Fidma container in.
cat > "$conf/conf.d/fidma.conf" <<CONF
listen_addresses = '*'
password_encryption = scram-sha-256
CONF
sed -i '/# fidma$/d' "$conf/pg_hba.conf"
echo "host fidma fidma $app_ip/32 scram-sha-256 # fidma" >> "$conf/pg_hba.conf"
systemctl restart postgresql

self=$(hostname -I | awk '{print $1}')
echo
if [ -n "$pw" ]; then
  echo "FIDMA_DATABASE_URL=postgres://fidma:$pw@$self:5432/fidma?sslmode=disable"
else
  echo "Role fidma already existed; its password is unchanged (use --new-password for a new one)."
fi
