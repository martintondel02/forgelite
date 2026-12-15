#!/bin/sh
# Creates the separate ForgeLite BFF database and role on the first PostgreSQL
# boot. The official postgres entrypoint only runs /docker-entrypoint-initdb.d
# when the data volume is empty, so this is a one-time bootstrap.
#
# The password is read from the Compose secret file referenced by
# FORGELITE_DB_PASSWORD_FILE (never from a plaintext environment variable).
set -eu

if [ -z "${FORGELITE_DB_NAME:-}" ] || [ -z "${FORGELITE_DB_USER:-}" ]; then
	echo "forgelite-db-init: FORGELITE_DB_NAME and FORGELITE_DB_USER must be set" >&2
	exit 1
fi

if [ -z "${FORGELITE_DB_PASSWORD_FILE:-}" ] || [ ! -r "${FORGELITE_DB_PASSWORD_FILE}" ]; then
	echo "forgelite-db-init: FORGELITE_DB_PASSWORD_FILE must point at a readable secret file" >&2
	exit 1
fi

forgelite_db_password="$(cat "${FORGELITE_DB_PASSWORD_FILE}")"

psql -v ON_ERROR_STOP=1 \
	--username "${POSTGRES_USER}" \
	--dbname "${POSTGRES_DB}" \
	-v forgelite_db_user="${FORGELITE_DB_USER}" \
	-v forgelite_db_name="${FORGELITE_DB_NAME}" \
	-v forgelite_db_password="${forgelite_db_password}" <<-'EOSQL'
		create role :"forgelite_db_user" login password :'forgelite_db_password';
		create database :"forgelite_db_name" owner :"forgelite_db_user";
	EOSQL

echo "forgelite-db-init: created database ${FORGELITE_DB_NAME} owned by ${FORGELITE_DB_USER}"
