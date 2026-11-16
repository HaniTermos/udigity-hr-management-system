#!/bin/sh
# certbot deploy hook: copy the renewed mail.udigity.com certificate to Mailu and reload its front.
# Install: /etc/letsencrypt/renewal-hooks/deploy/mailu.sh (chmod 755). Runs only for this certificate.
set -eu
case " ${RENEWED_DOMAINS:-} " in *" mail.udigity.com "*) ;; *) exit 0 ;; esac
install -m 600 "$RENEWED_LINEAGE/fullchain.pem" /opt/mailu/certs/cert.pem
install -m 600 "$RENEWED_LINEAGE/privkey.pem" /opt/mailu/certs/key.pem
cd /opt/mailu && docker compose restart front
