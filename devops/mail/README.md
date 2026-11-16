# Mailu mail server (team.udigity.com)

Self-hosted mail for **@team.udigity.com** on the same Hostinger VPS as the HR system (set up 2026-11-16).
`@udigity.com` itself (e.g. admin@udigity.com) stays at **Hostinger Email**; its MX/SPF records are not touched.

| | |
|---|---|
| Webmail | https://mail.udigity.com/webmail |
| Admin (mailboxes, aliases) | https://mail.udigity.com/admin |
| Server dir | `/opt/mailu` (`docker-compose.yml`, `mailu.env` = secrets, data dirs) |
| Mailu version | 2024.06 (`MAILU_VERSION`), antivirus off, webmail Roundcube |
| HR sender | `noreply@team.udigity.com` (HR `backend.env`: SMTP_HOST=mail.udigity.com, 465, SECURE=true) |
| Initial passwords | `/root/mailu-initial-passwords.txt` (root only). Change admin's in the admin UI; do **not** change noreply's without updating `SMTP_PASS` in `/opt/udigity/app/devops/env/backend.env` |

## How it is wired

- Host nginx (owns 80/443) → `/etc/nginx/sites-available/mail.udigity.com` (this folder's `nginx-mail.udigity.com.conf`, certbot added HTTPS) → Mailu front on `127.0.0.1:8081`.
- Mail ports 25, 465, 587, 993 are published by Mailu's front on 185.172.57.62. `TLS_FLAVOR=mail`: TLS on those ports with the certbot certificate,
  copied to `/opt/mailu/certs/{cert,key}.pem` on every renewal by `/etc/letsencrypt/renewal-hooks/deploy/mailu.sh` (`certbot-deploy-hook.sh`).
- Postfix sends over IPv4 only (`overrides/postfix/postfix.cf`): the VPS has no working IPv6 route and the IPv6 PTR is Hostinger's default.

## DNS (zone udigity.com at Hostinger)

| Type | Name | Value |
|---|---|---|
| A | mail | 185.172.57.62 |
| MX | team | 10 mail.udigity.com |
| TXT | team | `v=spf1 mx a:mail.udigity.com -all` |
| TXT | dkim._domainkey.team | `v=DKIM1; k=rsa; p=…` (Mailu admin → Mail domains → team.udigity.com → details) |
| TXT | _dmarc.team | `v=DMARC1; p=quarantine; rua=mailto:admin@team.udigity.com; adkim=s; aspf=s` |
| PTR (hPanel → VPS → IP address) | 185.172.57.62 | mail.udigity.com |

## Day-to-day

```bash
cd /opt/mailu && docker compose ps                       # status
cd /opt/mailu && docker compose pull && docker compose up -d   # update within 2024.06
journalctl SYSLOG_IDENTIFIER=mailu-smtp -f               # delivery log (status=sent / deferred / bounced)
```

Add a mailbox: admin UI → Mail domains → team.udigity.com → Users → Add user.
Back up `/opt/mailu` (mail, data, dkim, mailu.env) with the rest of the server; losing `dkim/` means publishing a new DKIM record.
