#!/bin/sh
# ForgeLite production container entrypoint.
#
# The Compose stack delivers BFF secrets as files under /run/secrets/ (Compose
# secrets). The Fastify BFF reads plain environment variables, so this
# entrypoint promotes `<NAME>_FILE` variables to their plain `<NAME>` before
# starting the process. Credentials therefore never appear in the image, the
# compose file or `docker inspect`.
#
# The file must contain only the secret value (Compose writes it without a
# trailing newline; command substitution strips one if present).
set -eu

file_env() {
	var="$1"
	file_var="${var}_FILE"
	eval "file_path=\${${file_var}:-}"
	if [ -n "$file_path" ]; then
		if [ ! -r "$file_path" ]; then
			echo "forgelite-entrypoint: ${file_var} points to an unreadable file: ${file_path}" >&2
			exit 1
		fi
		value="$(cat "$file_path")"
		export "${var}=${value}"
		unset "${file_var}"
	fi
}

# BFF auth/OAuth secrets.
file_env SESSION_SECRET
file_env OIDC_CLIENT_SECRET
# PostgreSQL session store. Compose always provides this via a secret; local
# runs may omit it to use the BFF's in-memory fallback.
file_env DATABASE_URL

# Fail closed when the placeholders from .env.example were never replaced.
require_real_secret() {
	var="$1"
	eval "value=\${${var}:-}"
	case "$value" in
	"")
		echo "forgelite-entrypoint: ${var} is empty; set it in deploy/.env" >&2
		exit 1
		;;
	replace-with-*)
		echo "forgelite-entrypoint: ${var} still contains the .env.example placeholder; generate a real secret" >&2
		exit 1
		;;
	esac
}

require_real_secret SESSION_SECRET
require_real_secret OIDC_CLIENT_SECRET

# DATABASE_URL is optional (in-memory fallback) but must be a real postgres URL
# when set, and never the .env.example placeholder.
if [ -n "${DATABASE_URL:-}" ]; then
	case "$DATABASE_URL" in
	postgres://*|postgresql://*)
		;;
	*)
		echo "forgelite-entrypoint: DATABASE_URL must be a postgres:// or postgresql:// URL" >&2
		exit 1
		;;
	esac
	case "$DATABASE_URL" in
	*replace-with-*)
		echo "forgelite-entrypoint: DATABASE_URL still contains a replace-with-... placeholder; configure deploy/.env" >&2
		exit 1
		;;
	esac
fi

exec "$@"
