# Proxmox

Fidma on a Proxmox VE 9.1+ host as two containers, reached through a Caddy
that already runs there, at `https://fidma.tootit.se`, updating itself from
`main`. The setup follows ProWiki's (`clbi/ProWiki`, `docs/proxmox.md`,
"OCI-image direkt som LXC"). Files are in [`deploy/proxmox/`](../../deploy/proxmox/).
Not yet tried on the real host.

| Container | What | Start size |
|---|---|---|
| `fidma` (CT 211) | The image `ghcr.io/clbi/fidma:main` run directly as an LXC (OCI application container). Holds no data. | 1 core, 256 MB, 2 GB |
| `fidma-db` (CT 212) | Debian 13 LXC with Postgres 17 | 1 core, 512 MB, 4 GB |

```
internet ─► Caddy (existing) ─► fidma :8080 ─► fidma-db :5432
                                   ▲
host: fidma-oci.timer, every 10 min: new image? snapshot fidma-db, recreate fidma
```

Why this split: the Fidma image is distroless (one static binary), so
there is nothing to patch inside it, and updating means swapping the
whole container, which Proxmox's OCI support does well. Postgres holds
all the state, so it gets an ordinary Debian container with a shell,
`apt` security updates and snapshots.

OCI application containers are a technology preview in Proxmox VE 9.1.
`pveversion` must say 9.1 or newer.

## 1. Pick addresses

Both containers get fixed MAC addresses (in `oci.conf` and the `pct
create` below). Add DHCP reservations for them in the router, or use
static addresses (`IP=` and `GATEWAY=` in `oci.conf`, `ip=` in `pct
create`). The examples use `192.168.1.50` for `fidma` and `192.168.1.51`
for `fidma-db`.

| Container | MAC |
|---|---|
| fidma | `BC:24:11:F1:D0:01` |
| fidma-db | `BC:24:11:F1:D0:02` |

## 2. Database container

On the Proxmox host, as root. The ids 211 and 212 are examples: check
with `pct list` that they are free, and use the ids you pick in
`CTID` and `DB_CTID` in `oci.conf`. A wrong `DB_CTID` makes every
update snapshot some other container instead of the database.

```sh
pveam update
pveam available --section system | grep debian-13      # note the newest name
pveam download local debian-13-standard_13.1-2_amd64.tar.zst   # that name

pct create 212 local:vztmpl/debian-13-standard_13.1-2_amd64.tar.zst \
  --hostname fidma-db --cores 1 --memory 512 --swap 512 \
  --rootfs local-lvm:4 \
  --net0 name=eth0,bridge=vmbr0,ip=dhcp,hwaddr=BC:24:11:F1:D0:02 \
  --unprivileged 1 --features nesting=1 --onboot 1 --startup order=1
pct start 212

curl -fsSLO https://raw.githubusercontent.com/clbi/Fidma/main/deploy/proxmox/fidma-db-setup.sh
pct push 212 fidma-db-setup.sh /root/fidma-db-setup.sh
pct exec 212 -- bash /root/fidma-db-setup.sh 192.168.1.50    # the fidma address
```

The script installs Postgres and unattended security upgrades, creates
role and database `fidma`, lets only the given address connect, and
prints `FIDMA_DATABASE_URL`. Keep that line for step 3. Running it again
is safe; `--new-password` gives the role a new password.

Debian 13 needs `nesting=1` in an unprivileged container, or systemd
starts degraded.

`rootfs` must be on storage that supports snapshots (`local-lvm` or ZFS),
because every update snapshots this container first.

The sizes fit a small demo. Images, fonts and version history live in
Postgres, so the disk is what grows: `pct resize 212 rootfs +4G` adds
space without downtime, and `pct set 212 --memory 1024` (or
`MEMORY_MB` in `oci.conf` for Fidma) gives more memory.

## 3. Fidma container

On the host, as root:

```sh
apt install -y skopeo curl
mkdir -p /etc/fidma && chmod 700 /etc/fidma
base=https://raw.githubusercontent.com/clbi/Fidma/main/deploy/proxmox/oci
curl -fsSL -o /usr/local/sbin/fidma-oci.sh $base/fidma-oci.sh
chmod +x /usr/local/sbin/fidma-oci.sh
curl -fsSL -o /etc/fidma/oci.conf $base/oci.conf.example
curl -fsSL -o /etc/fidma/fidma.env $base/fidma.env.example
chmod 600 /etc/fidma/fidma.env
for f in fidma-oci.service fidma-oci.timer; do
  curl -fsSL -o /etc/systemd/system/$f $base/$f
done
```

Edit `/etc/fidma/oci.conf` (container id, storage, network, `DB_CTID`)
and `/etc/fidma/fidma.env`:

| Variable | Value |
|---|---|
| `FIDMA_DATABASE_URL` | The line from step 2 |
| `FIDMA_BASE_URL` | `https://fidma.tootit.se` |
| `FIDMA_BOOTSTRAP_ADMIN_EMAIL` | Your email; it is always an admin |
| `FIDMA_BACKUP_PASSPHRASE` | 16+ characters; keep a copy in a password manager |
| `FIDMA_SECRET_KEY` | A long random string (`openssl rand -base64 32`); encrypts passwords and keys saved under Settings in the app. Keep a copy: if it changes, those must be entered again |

Everything else (email, backups, the AI assistant, sign-in providers) can
be set by an admin under Settings in the app. A variable you also set here
wins and locks that setting in the app.

The variables are written into the container's Proxmox configuration, so
Proxmox administrators can read them under Options.

Then create it and turn on updates:

```sh
/usr/local/sbin/fidma-oci.sh
systemctl daemon-reload
systemctl enable --now fidma-oci.timer
```

The first run pulls the image, creates CT 211, starts it and waits for
`/readyz` (migrations run at start). The one-time link to set the admin
password is in the container's console in the web interface (the image
has no shell, so `pct enter` does not work).

## 4. Caddy

Point `fidma.tootit.se` at the same public address as the other names
behind the Caddy (an A or CNAME record), add the site block from
[`deploy/proxmox/Caddyfile`](../../deploy/proxmox/Caddyfile) to that
Caddy's configuration with the Fidma address, and reload Caddy. It gets
the certificate itself and passes the websockets that live editing uses
(`/rooms/*`) without extra settings. Do not forward 8080 in the router.

Fidma does not read `X-Forwarded-For` yet, so the audit log records the
Caddy's address instead of the user's.

## 5. Automatic updates

Every merge to `main` builds `ghcr.io/clbi/fidma:main` (workflow *Release
image*, a few minutes). `fidma-oci.timer` runs `fidma-oci.sh` every ten
minutes. It asks the registry for the image digest and does nothing when
it is unchanged. When it changed, it:

1. pulls the image as a container template,
2. stops Fidma and snapshots `fidma-db` (`fidma_<date>_<time>`; the newest
   five are kept),
3. destroys CT 211, creates it again with the same id, MAC, mount and
   environment, and starts it.

That is about half a minute of downtime. `journalctl -u fidma-oci -n 30`
shows what the last run did; `GET /api/v1/meta` shows the running
version.

- **Pin a version**: `IMAGE=ghcr.io/clbi/fidma:sha-<full commit hash>` in
  `oci.conf`, then `fidma-oci.sh --force`.
- **Roll back**: a migration can make the database too new for an older
  Fidma, so roll both back together: `pct stop 211`, `pct rollback 212
  fidma_<date>_<time>`, pin the previous `sha-` tag, `fidma-oci.sh
  --force`. Work saved after the snapshot is lost.
- **Changed `fidma.env`**: `fidma-oci.sh --force` recreates the container
  with it.

## 6. Backups

1. **Fidma's own**: a daily encrypted backup of all data to
   `/data/backups` in the container, which is `DATA_DIR/backups`
   (`/srv/fidma/data/backups`) on the host. See [backup.md](../backup.md).
   Put `DATA_DIR` on another disk or a NAS mount if you can.
2. **A Proxmox backup job** (Datacenter, Backup) of CT 212, to other
   storage or Proxmox Backup Server. CT 211 needs none: it is rebuilt from
   the image. vzdump does not include bind mounts, so `DATA_DIR` needs its
   own copy somewhere else.
3. The update snapshots above are for rolling back an update, not backups.

Test a restore once (`fidma backup restore`, into a fresh database) before
relying on it.

## If something goes wrong

- **`pull failed`**: `TEMPLATE_STORAGE` needs the content type *Container
  template*, and the host must reach `ghcr.io`. The package must be
  public: GitHub, clbi, Packages, fidma, Package settings.
- **`snapshot of 212 failed`**: the database container is on storage
  without snapshots, or `DB_CTID` is wrong. Fidma is left stopped; fix it
  or empty `DB_CTID`, then run the script again.
- **`did not answer /readyz`**: open CT 211's console. Usually the
  database URL, or `pg_hba.conf` does not allow Fidma's address (run
  `fidma-db-setup.sh` again with the right address).
- **Live editing does not connect**: the proxy in front must pass
  websockets and keep the `Host` header; Caddy does both by default.
