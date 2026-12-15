# Proxmox (plan)

Status: plan, not yet tried on real hardware. Steps marked **(to build)**
need a change in this repository first.

Fidma runs on one Proxmox VE host as two containers next to each other,
with nothing else needed:

| Container | What | Size to start with |
|---|---|---|
| `fidma` | The Fidma image as an application container (no OS inside, only `/fidma`) | 1 core, 512 MB RAM, 2 GB disk |
| `fidma-db` | Debian 13 LXC with Postgres 17 from Debian | 1 core, 1 GB RAM, 8 GB disk |

Both are unprivileged LXC containers on the same bridge (`vmbr0`) with
fixed addresses. The host may also run other guests, such as Home
Assistant OS as a VM; these two use little memory when idle.

```
LAN / reverse proxy ──► fidma :8080 ──► fidma-db :5432
                          │
                          └─ /backups (mount point on other storage)
```

## Why this split

- **Fidma as an OCI container.** Proxmox VE 9.1 and newer can turn an OCI
  (Docker) image into an LXC container. The image is the same one CI builds
  and Fly runs: distroless, a single static binary, under 60 MB. No Docker
  inside a VM, and no OS to patch inside the container. The feature is a
  technology preview in 9.1, and a container cannot be switched to a newer
  image: updating means recreating it (see [Updating](#updating)), which is
  fine because the container holds no state.
- **Postgres in an ordinary Debian LXC.** The database is the only state.
  An ordinary container gives a shell, `apt` security updates, `psql`,
  `pg_hba.conf` and Proxmox snapshots, and is updated in place. An OCI
  Postgres container would have to be recreated on every patch.

If the host runs Proxmox older than 9.1, or the OCI preview misbehaves,
use the [fallback](#fallback-fidma-in-a-debian-lxc): Fidma's binary in a
Debian LXC under systemd. Everything else stays the same.

## 1. Publish the image (to build)

Proxmox pulls images from a registry. Add a workflow that pushes the image
CI already builds to `ghcr.io/clbi/fidma` on every merge to `main`
(`:main` and `:sha-<commit>`) and on version tags (`:v1.2.3`, `:latest`),
for `linux/amd64`. The repository is public, so the package can be public
and Proxmox needs no registry credentials.

Until then an image can be built anywhere and uploaded as a file:
`docker build -t fidma . && skopeo copy docker-daemon:fidma:latest
oci-archive:fidma.tar`, then upload `fidma.tar` to the host's template
storage.

## 2. Database container

Create a Debian 13 container (`fidma-db`, unprivileged, fixed IP such as
`192.168.1.51/24`), then inside it:

```sh
apt update && apt install -y postgresql
su postgres -c "psql -c \"CREATE ROLE fidma LOGIN PASSWORD '<long random password>'\""
su postgres -c "createdb -O fidma fidma"
```

Let only the Fidma container connect:

```sh
# /etc/postgresql/17/main/postgresql.conf
listen_addresses = '*'
# /etc/postgresql/17/main/pg_hba.conf
host  fidma  fidma  192.168.1.50/32  scram-sha-256
```

`systemctl restart postgresql`. Turn on unattended upgrades for security
patches. Add a firewall rule in Proxmox (Datacenter, Firewall, or on the
container) that allows 5432 only from the Fidma container.

Fidma uses plain Postgres 15 or newer, keeps its tables in schema `fidma`
and runs its own migrations at start, so nothing else is set up by hand.

## 3. Fidma container

In the Proxmox UI: storage `local`, CT Templates, **Pull from OCI
Registry**, `ghcr.io/clbi/fidma:latest`. Then Create CT from that template:
unprivileged, fixed IP such as `192.168.1.50/24`, 2 GB disk, 512 MB RAM, a
mount point `/backups` on storage other than the system disk (a second
disk, a NAS share or PBS-backed storage).

Set the environment under the container's Options (they are not asked for
during creation):

| Variable | Value |
|---|---|
| `FIDMA_DATABASE_URL` | `postgres://fidma:<password>@192.168.1.51:5432/fidma?sslmode=disable` |
| `FIDMA_BASE_URL` | The address people open, such as `https://fidma.example.se` or `http://192.168.1.50:8080` |
| `FIDMA_BOOTSTRAP_ADMIN_EMAIL` | Your email; the start log prints a link to set its password |
| `FIDMA_BACKUP_TARGET` | `folder` |
| `FIDMA_BACKUP_DIR` | `/backups` |
| `FIDMA_BACKUP_PASSPHRASE` | 16+ characters, also kept outside the host |

Start it with "Start at boot" on and a boot order after `fidma-db`. The
image runs as user `nonroot` (uid 65532): the `/backups` mount must be
writable by it. Check `http://192.168.1.50:8080/readyz`.

Images and fonts are stored in Postgres by default (`FIDMA_ASSET_STORAGE=db`),
so the Fidma container has no data of its own besides `/backups`.

`sslmode=disable` is acceptable only because both containers sit on the
same host bridge and the firewall limits 5432 to Fidma. If the database
ever moves to another machine, turn on TLS in Postgres and use
`sslmode=require`.

## 4. Reaching it

Pick one; the choice only changes `FIDMA_BASE_URL`:

- **LAN only**: `http://<ip>:8080`. Simplest, but cookies are not marked
  Secure and the clipboard API needs HTTPS in some browsers, so paste from
  other apps may not work.
- **Reverse proxy with HTTPS on the LAN**: an existing proxy (Caddy,
  Nginx Proxy Manager, or the Home Assistant add-on) with a certificate
  for a name such as `fidma.home.example.se`. It must pass websockets
  (`/rooms/*`).
- **From outside**: Tailscale (no open ports) or a Cloudflare Tunnel to
  the proxy. Do not forward 8080 on the router.

## 5. Backups

Three layers, cheapest first:

1. Fidma's own daily encrypted backup to `/backups` (see
   [backup.md](../backup.md)); the passphrase is needed to restore, so keep
   it in a password manager.
2. A Proxmox backup job (vzdump, snapshot mode) of both containers, to
   other storage or Proxmox Backup Server.
3. A copy off the host now and then: `/backups` to a NAS or cloud bucket,
   or `FIDMA_BACKUP_TARGET=s3`.

Test a restore once, into a fresh `fidma-db`, before relying on it.

## Updating

- **Postgres**: `apt upgrade` inside `fidma-db` (or unattended upgrades).
  Major versions follow Debian releases.
- **Fidma**: pull the new tag, create a new container from it with the same
  IP, environment and `/backups` mount, stop the old one and start the new
  one. Migrations run at start. Keep the old container stopped for a day
  as the way back; a migration can make the database too new for it, so
  take a Proxmox snapshot of `fidma-db` first.
  **(to build)** a small script on the host, `fidma-update <tag>`, that
  does this with `pct` so it is one command.

## Fallback: Fidma in a Debian LXC

On Proxmox before 9.1: a Debian 13 container with the `fidma` binary from
a GitHub release **(to build: release workflow attaching
`fidma-linux-amd64`)** in `/usr/local/bin`, a `fidma` system user, the
variables above in `/etc/fidma/env` (mode 600), and a systemd unit:

```ini
[Unit]
Description=Fidma
After=network-online.target
Wants=network-online.target

[Service]
User=fidma
EnvironmentFile=/etc/fidma/env
ExecStart=/usr/local/bin/fidma serve
Restart=on-failure
TimeoutStopSec=20

[Install]
WantedBy=multi-user.target
```

Updating is replacing the binary and `systemctl restart fidma`.

## Open questions

- Proxmox version on the host (9.1+ for the OCI container).
- How Fidma is reached: LAN only, a reverse proxy with HTTPS, or from
  outside through Tailscale or a Cloudflare Tunnel.
- Where `/backups` lives: a second disk, a NAS, or a bucket.
- Free IP addresses on the LAN for the two containers.
