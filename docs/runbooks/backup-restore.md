# Runbook: backup and restore

Backup and restore procedure for the ForgeLite "ForgeLite Box" Compose stack
(`deploy/compose.yaml`). It follows Forgejo's official backup guidance and adds
the ForgeLite BFF and deployment secrets (spec §6.4).

> A backup is not complete until a restore drill has passed. Run a full restore
> before GA and quarterly thereafter (spec §6.9).

---

## 1. Targets (RPO / RTO)

| Profile | RPO | RTO | Mechanism provided here |
| --- | --- | --- | --- |
| Hobby / small team (**default profile 1**) | **24 h** | **4 h** | Nightly quiesced PostgreSQL dump + repository/config volume archives, copied off-host and encrypted |
| Team | 1 h | 2 h | Not included: add WAL archiving/PITR, object versioning and more frequent snapshots |
| Larger org | 15 min | 1 h | Not included: managed PostgreSQL PITR + replicated object storage |

The commands below implement the default 24 h / 4 h target. Schedule them
nightly (host cron/systemd timer) and monitor that the job ran.

---

## 2. What must be backed up

All pieces belong to the same point in time; never mix a database dump from one
day with repository archives from another.

| Asset | Location | Why |
| --- | --- | --- |
| Forgejo database | PostgreSQL database `POSTGRES_DB` (service `db`) | Users, repos, issues, PRs, reviews, permissions, OAuth apps, Actions metadata |
| Forgejo repository data | volume `forgelite-forgejo-repositories` (`/repositories`) | Bare Git repositories (all code, branches, tags) |
| Forgejo config and local storage | volume `forgelite-forgejo-data` (`/var/lib/gitea`) | `custom/conf/app.ini` (**SECRET_KEY**, DB password, `INTERNAL_TOKEN`), LFS, attachments, avatars, queues, indexers, SSH host keys |
| ForgeLite BFF database | PostgreSQL database `FORGELITE_DB_NAME`, created by the first-boot init script; active when `FORGELITE_DATABASE_URL` is set | Server-side sessions and BFF state (`SESSION_SECRET` is required to validate existing session cookies) |
| Deployment secrets and config | `deploy/.env`, `deploy/Caddyfile`, `deploy/compose.yaml` | Without `.env` and Forgejo's `SECRET_KEY`, encrypted data cannot be recovered |
| TLS material (optional) | volumes `forgelite-caddy-data`, `forgelite-caddy-config` | Certificates can be re-issued, but backing them up avoids ACME rate limits |
| Runner state (optional) | volume `forgelite-runner-data` | Runner registration/config; re-register if lost |

If you later enable S3/MinIO for LFS, attachments or Actions artifacts, back up
that object storage separately — the volume archives then no longer cover it.

---

## 3. Nightly backup (quiesced)

Run from the repository's `deploy/` directory. The stack is stopped only for
Forgejo writes: Caddy and PostgreSQL stay up.

```bash
cd deploy

# Load POSTGRES_USER, POSTGRES_DB, FORGELITE_DB_NAME from deploy/.env.
set -a; . ./.env; set +a

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="$PWD/backups/$STAMP"
mkdir -p "$BACKUP_DIR"
chmod 700 "$PWD/backups" "$BACKUP_DIR"

# 1. Quiesce Forgejo (and the runner if that profile is enabled) so the
#    database and repository volumes are consistent with each other.
docker compose stop web forgejo
# docker compose --profile runner stop runner   # only if the runner is enabled

# 2. PostgreSQL dumps (custom format, restore with pg_restore).
docker compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  --format=custom | gzip > "$BACKUP_DIR/forgejo-db.dump.gz"
docker compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$FORGELITE_DB_NAME" \
  --format=custom | gzip > "$BACKUP_DIR/forgelite-db.dump.gz"

# 3. Volume archives. The postgres image is reused so no extra image is pulled;
#    it contains tar and gzip. The volume is mounted read-only.
docker run --rm --user 0:0 \
  -v forgelite-forgejo-repositories:/source:ro \
  -v "$BACKUP_DIR":/backup \
  postgres:17-alpine \
  tar -czf /backup/forgejo-repositories.tgz -C /source .

docker run --rm --user 0:0 \
  -v forgelite-forgejo-data:/source:ro \
  -v "$BACKUP_DIR":/backup \
  postgres:17-alpine \
  tar -czf /backup/forgejo-data.tgz -C /source .

docker run --rm --user 0:0 \
  -v forgelite-caddy-data:/source:ro \
  -v "$BACKUP_DIR":/backup \
  postgres:17-alpine \
  tar -czf /backup/caddy-data.tgz -C /source .

# 4. Deployment configuration and secrets. deploy/.env contains credentials.
cp .env Caddyfile compose.yaml ../Dockerfile "$BACKUP_DIR"/
chmod 600 "$BACKUP_DIR/.env"

# 5. Bring the service back.
docker compose start forgejo
docker compose start web

# 6. Checksums for the archive set.
( cd "$BACKUP_DIR" && sha256sum ./* > SHA256SUMS )
```

Then **encrypt and copy off-host** to a separate location (different host,
provider or bucket), for example:

```bash
# age example (install age and keep the private key off this host):
tar -czf - -C "backups/$STAMP" . | age -r "$AGE_RECIPIENT" > "/offsite/forgelite-$STAMP.tar.gz.age"

# gpg alternative:
tar -czf - -C "backups/$STAMP" . | gpg --symmetric --cipher-algo AES256 > "/offsite/forgelite-$STAMP.tar.gz.gpg"
```

Retention suggestion: 7 daily, 4 weekly, 12 monthly; adjust to your policy.
Store at least one copy away from the host that runs the stack.

> For a maintenance window you may instead stop the whole stack
> (`docker compose stop`) before step 2; the dump/archive commands above also
> work for stopped application containers because `db` keeps running. Never
> back up PostgreSQL by copying `forgelite-postgres-data` while PostgreSQL is
> running.

---

## 4. Restore (fresh host or disaster recovery)

Prerequisites: this repository checkout, the matching `deploy/.env` (from the
backup), the Docker image tag used at backup time, and the encrypted backup set.

```bash
cd deploy

# 0. Load the environment and extract the backup set to a working directory.
set -a; . ./.env; set +a
STAMP=YYYYMMDDTHHMMSSZ
RESTORE="$PWD/restore/$STAMP"
mkdir -p "$RESTORE"
tar -xzf "/path/to/forgelite-$STAMP.tar.gz" -C "$RESTORE"   # after decrypting

# 1. Create the PostgreSQL volume and databases on the fresh host.
docker compose up -d db
docker compose ps db          # wait for "healthy"

# 2. Restore the databases (the init script created empty databases on first
#    boot; --clean --if-exists makes the restore repeatable).
gunzip -c "$RESTORE/forgejo-db.dump.gz" | \
  docker compose exec -T db pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
    --clean --if-exists --no-owner
gunzip -c "$RESTORE/forgelite-db.dump.gz" | \
  docker compose exec -T db pg_restore -U "$POSTGRES_USER" -d "$FORGELITE_DB_NAME" \
    --clean --if-exists --no-owner

# 3. Recreate the Forgejo volumes and restore them. The stack must be down so
#    no container is using the volumes; rootless Forgejo and the BFF run as
#    UID/GID 1000, so the extracted tree must be owned by 1000:1000.
docker compose stop web forgejo caddy 2>/dev/null || true
docker volume create forgelite-forgejo-repositories >/dev/null
docker volume create forgelite-forgejo-data >/dev/null

docker run --rm --user 0:0 \
  -v forgelite-forgejo-repositories:/target \
  -v "$RESTORE":/backup:ro \
  postgres:17-alpine \
  sh -c 'tar -xzf /backup/forgejo-repositories.tgz -C /target && chown -R 1000:1000 /target'

docker run --rm --user 0:0 \
  -v forgelite-forgejo-data:/target \
  -v "$RESTORE":/backup:ro \
  postgres:17-alpine \
  sh -c 'tar -xzf /backup/forgejo-data.tgz -C /target && chown -R 1000:1000 /target'

# 4. Optional: restore Caddy data so existing certificates/account are reused.
docker volume create forgelite-caddy-data >/dev/null
docker run --rm --user 0:0 \
  -v forgelite-caddy-data:/target \
  -v "$RESTORE":/backup:ro \
  postgres:17-alpine \
  sh -c 'tar -xzf /backup/caddy-data.tgz -C /target'

# 5. Start the stack. Forgejo waits for the database; the BFF waits for Forgejo.
docker compose up -d
docker compose ps
docker compose logs -f --tail=200 forgejo web caddy
```

Restore the deployment config and secrets if they differ from the running
checkout (`cp "$RESTORE/.env" .env`, then recreate the affected services).

### Post-restore verification checklist

1. `docker compose ps` — `db`, `forgejo`, `web`, `caddy` are healthy.
2. `curl -sS https://APP_HOST/api/health` and `/api/ready` return healthy; the
   dashboard does not report degraded upstream.
3. Sign in through Forgejo OAuth and load a repository, an issue and a pull
   request from the restored data.
4. `git clone` one repository over HTTPS **and** over SSH
   (`ssh://git@GIT_HOST:PUBLIC_SSH_PORT/<owner>/<repo>.git`).
5. Spot-check LFS objects and Actions artifacts if the instance uses them.
6. Re-run the trust-boundary checks from [`deploy/README.md`](../../deploy/README.md#verify-the-trust-boundary).
7. With the PostgreSQL session store configured, restart `web` and confirm an
   already signed-in browser session survives (and `/api/ready` returns 200).
   If it returns 503, the BFF cannot reach the `forgelite` database.
8. Forgejo admin maintenance after a restore:
   - run the "Update the `.ssh/authorized_keys` file with Forgejo SSH keys" cron;
   - run the "Update the `.ssh/authorized_principals` file with Forgejo SSH principals" cron;
   - rebuild the issue indexer if it was not restored.
9. Record the drill result and the achieved restore time in the operations log.

---

## 5. Notes and failure modes

- **Sessions:** with `FORGELITE_DATABASE_URL` configured (the Compose default)
  sessions are stored in the `forgelite` PostgreSQL database and are included in
  the database dump. Restore the BFF database and keep the same
  `SESSION_SECRET` in `deploy/.env`, or the restored session cookies cannot be
  validated. Without `DATABASE_URL` the BFF uses the in-memory dev fallback and
  a restart signs every user out.
- **Mismatched restore:** restoring only the database but not the repository
  volume (or vice versa) produces missing or stale repositories. Always restore
  the database and both Forgejo volumes from the same timestamp.
- **Missing `SECRET_KEY`:** restoring the database without
  `forgelite-forgejo-data` (which contains `app.ini`) breaks encrypted values:
  webhook credentials, Actions secrets, mirror credentials and 2FA. The archive
  set above includes it.
- **TLS:** re-issuing certificates is fine but counts against ACME rate limits;
  restoring `caddy-data` avoids unnecessary re-issuance.
- **Permissions:** files inside `forgelite-forgejo-*` volumes must be owned by
  UID/GID 1000. A restore performed as another user (or copied with the wrong
  ownership) makes Forgejo/BFF fail to read repositories.
- **Object storage:** if LFS/packages/artifacts are moved to S3/MinIO later,
  include that storage in the nightly job; the volume archives no longer cover
  it.
- **Backup hygiene:** never leave unencrypted backups on shared storage; never
  commit backups or `deploy/.env` to Git. Verify checksums before restoring.

Forgejo upstream reference:
<https://forgejo.org/docs/latest/admin/setup/backup/>
