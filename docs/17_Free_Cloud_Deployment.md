> **Deployment update — 18 Dec 2026:** The current staging API is already hosted on Cloudflare Workers with D1 and KV; the Android review build is produced by GitHub Actions. The always-on PC/cloud-VM Docker deployment below describes the legacy backend option, not the current staging deployment. This does not mean production has been migrated or approved for cutover.

---

# 17. Deploying BIZsuit

BIZsuit can run on a shop-owned always-on PC or on a public cloud VM. The application stack is packaged in `docker-compose.prod.yml`: PostgreSQL, Redis, FastAPI, and Caddy (web app + API + automatic HTTPS).

> **Important availability note:** the software stack is free/open-source, but a reliable public server that stays online is not guaranteed to be free or available without account verification. A shop PC is reachable only while it is powered on and connected. Do not promise remote access while that PC is off.

## Option A — Shop PC on the local Wi-Fi

1. Use an always-on Windows/Linux PC or mini-PC with 4 GB+ RAM. Install Docker Desktop (Windows) or Docker Engine (Linux).
2. Copy the project, then:
   ```bash
   cp .env.example .env
   # Set DOMAIN=:80, JWT_SECRET (openssl rand -hex 32), and POSTGRES_PASSWORD.
   docker compose -f docker-compose.prod.yml up -d --build
   ```
3. Give the PC a fixed IP in the router. Devices on the same Wi-Fi open `http://<server-ip>`. In the mobile app, use **Server** on the sign-in screen and enter that server address.
4. Back up the database regularly with `scripts/backup_db.sh` (or `.ps1`) and test restoring a backup.

This option is not remotely available when the PC is off. Plain HTTP is for the shop LAN only.

## Option B — Public cloud VM

A public VM needs a provider account, public IP, DNS, and inbound TCP 80/443. Oracle Cloud Always Free has offered eligible free VM capacity, but account signup can require card-based identity verification and capacity is not guaranteed. If no eligible VM/account is available, this option cannot be deployed yet.

1. Create an Ubuntu VM and allow inbound TCP 80 and 443.
2. Install Docker: `curl -fsSL https://get.docker.com | sh`.
3. Point a domain/subdomain (for example, a DuckDNS subdomain) to the VM's public IP.
4. Clone the repository, set `.env` values (`DOMAIN`, `ACME_EMAIL`, a random `JWT_SECRET`, and a strong `POSTGRES_PASSWORD`), then run:
   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   ```
5. Caddy obtains HTTPS automatically. Open `https://<your-domain>`. Configure backups and SMTP before real customer use.

## Build the Android APK for the actual server

The APK must use a reachable API URL. **Never ship the old Tailscale preview address or the example `pos.example.com` URL as if it were a live server.**

For an EAS preview APK, set the environment variable in the build environment before running EAS:
```powershell
$env:EXPO_PUBLIC_API_URL="https://<your-domain>/api/v1"
eas build --platform android --profile preview
```

For a production Android App Bundle:
```powershell
$env:EXPO_PUBLIC_API_URL="https://<your-domain>/api/v1"
eas build --platform android --profile production
```

The same variable can be set in the EAS environment used by the build. Users can still change the server from the sign-in screen. Do not build a public-demo APK until the server URL is real and reachable.

For the Docker-based Android build documented in `.env.example`, set `APK_API_URL=https://<your-domain>/api/v1` in the root `.env` before running the Android build profile.

## Go-live checklist

- Use unique production secrets; `JWT_SECRET` must be random and at least 32 characters.
- Change the database password; never commit `.env` or secrets.
- Verify database migrations complete and check `/health`.
- Create the first platform admin using the command documented in the deployment guide.
- Configure SMTP if customer emails are required.
- Set company/contact details in the privacy policy.
- Back up the database and test a restore.
- Test owner/staff roles, attendance, leave, payroll, QR ordering, and customer order flow against the deployed server before inviting real users.

Payroll in this release is an owner-managed salary ledger with configurable OT, bonus, and deductions; it is not statutory tax or legal payroll calculation.
