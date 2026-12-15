#!/bin/sh
# Creates the separate OpenGit BFF database and role on the first PostgreSQL
# boot. The official postgres entrypoint only runs /docker-entrypoint-initdb.d
# when the data volume is empty, so this is a one-time bootstrap.
#
# The password is read from the Compose secret file referenced by
# OPENGIT_DB_PASSWORD_FILE (never from a plaintext environment variable).
set -eu

if [ -z "${OPENGIT_DB_NAME:-}" ] || [ -z "${OPENGIT_DB_USER:-}" ]; then
	echo "opengit-db-init: OPENGIT_DB_NAME and OPENGIT_DB_USER must be set" >&2
	exit 1
fi

if [ -z "${OPENGIT_DB_PASSWORD_FILE:-}" ] || [ ! -r "${OPENGIT_DB_PASSWORD_FILE}" ]; then
	echo "opengit-db-init: OPENGIT_DB_PASSWORD_FILE must point at a readable secret file" >&2
	exit 1
fi

opengit_db_password="$(cat "${OPENGIT_DB_PASSWORD_FILE}")"

psql -v ON_ERROR_STOP=1 \
	--username "${POSTGRES_USER}" \
	--dbname "${POSTGRES_DB}" \
	-v opengit_db_user="${OPENGIT_DB_USER}" \
	-v opengit_db_name="${OPENGIT_DB_NAME}" \
	-v opengit_db_password="${opengit_db_password}" <<-'EOSQL'
		create role :"opengit_db_user" login password :'opengit_db_password';
		create database :"opengit_db_name" owner :"opengit_db_user";
	EOSQL

echo "opengit-db-init: created database ${OPENGIT_DB_NAME} owned by ${OPENGIT_DB_USER}"
