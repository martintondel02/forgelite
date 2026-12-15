#!/bin/sh
# ForgeLite stack preflight: fail closed before any service starts if a required
# secret is missing, empty or still an .env.example placeholder.
#
# Runs as a one-shot Compose service (`secrets-preflight`) with every secret
# mounted under /run/secrets/. Never prints secret values.
#
# SECRETS_DIR can override the mount directory for local testing
# (deploy/scripts/validate-deployment.py exercises this script).
set -eu

secrets_dir="${SECRETS_DIR:-/run/secrets}"
failures=0
secret_value=""

fail() {
	echo "secrets-preflight: $*" >&2
	failures=$((failures + 1))
}

# Load a secret into $secret_value; returns non-zero on missing/empty/placeholder.
read_secret() {
	name="$1"
	file="${secrets_dir}/${name}"
	secret_value=""
	if [ ! -r "$file" ]; then
		fail "missing secret file ${file}"
		return 1
	fi
	# Strip one trailing newline if an editor or secret manager added one.
	secret_value="$(cat "$file")"
	if [ -z "$secret_value" ]; then
		fail "secret ${name} is empty"
		return 1
	fi
	case "$secret_value" in
	replace-with-*)
		fail "secret ${name} still contains the .env.example placeholder; generate a real value"
		return 1
		;;
	esac
	return 0
}

check_required() {
	name="$1"
	read_secret "$name" || return 0
	printf 'secrets-preflight: %s ok (%s chars)\n' "$name" "$(printf '%s' "$secret_value" | wc -c | tr -d ' ')"
}

# The seven secrets the stack consumes. Compose injects each as a file.
check_required postgres_password
check_required forgejo_secret_key
check_required forgejo_jwt_secret
check_required forgelite_db_password
check_required session_secret
check_required oidc_client_secret
check_required forgelite_database_url

# Forgejo decodes [oauth2] JWT_SECRET as unpadded URL-safe base64 of exactly
# 32 bytes. A malformed value makes Forgejo generate its own JWT_SECRET, which
# then conflicts with JWT_SECRET_URI on the next boot.
if read_secret forgejo_jwt_secret; then
	case "$secret_value" in
	*[!A-Za-z0-9_-]*)
		fail "forgejo_jwt_secret must be unpadded URL-safe base64 (A-Z a-z 0-9 - _)"
		;;
	esac
	if [ "${#secret_value}" -ne 43 ]; then
		fail "forgejo_jwt_secret must decode to 32 bytes (43 URL-safe base64 chars), got ${#secret_value}"
	fi
fi

# The BFF session-store URL is a postgres:// URL whose password must be the
# same FORGELITE_DB_PASSWORD the init script used to create the BFF role.
if read_secret forgelite_database_url; then
	url="$secret_value"
	case "$url" in
	postgres://*|postgresql://*)
		;;
	*)
		fail "forgelite_database_url must start with postgres:// or postgresql://"
		;;
	esac
	case "$url" in
	*replace-with-*)
		fail "forgelite_database_url still contains a replace-with-... placeholder"
		;;
	esac
	case "$url" in
	*"@"*)
		;;
	*)
		fail "forgelite_database_url must include user:password@host (expected postgres://user:pass@db:5432/forgelite)"
		;;
	esac
	# The database name is the path after the host: expect a non-empty segment.
	after_host="${url#*@}"
	case "$after_host" in
	*/*)
		database_name="${after_host#*/}"
		;;
	*)
		database_name=""
		;;
	esac
	if [ -z "$database_name" ]; then
		fail "forgelite_database_url must include a database name (expected .../forgelite)"
	fi
fi

if [ "$failures" -ne 0 ]; then
	echo "secrets-preflight: refusing to start the stack ($failures problem(s)); fix deploy/.env and retry" >&2
	exit 1
fi

echo "secrets-preflight: all required secrets look valid"
exit 0
