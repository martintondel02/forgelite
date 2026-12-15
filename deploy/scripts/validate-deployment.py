#!/usr/bin/env python3
"""Static validation for the ForgeLite deployment artifacts.

This script runs without Docker (Docker is not required to check the files):
it validates YAML syntax and enforces the deployment invariants from
docs/FORGELITE_PRODUCTION_SPEC.md §5.3, §6 and Appendices B/C:

  * Compose: rootless Forgejo pinned, PostgreSQL 17, Caddy 2, dedicated internal
    api network with the fixed BFF address 172.30.0.10, reverse-proxy API auth
    trusted only from that address, split forgejo-data/forgejo-repositories
    volumes with the repository volume read-only in the BFF, no published
    Forgejo HTTP/API port, healthchecks, restart policies, Compose secrets.
  * .env.example documents every variable referenced by compose and contains
    no real-looking secrets.
  * Caddyfile: both hosts, TLS headers/compression, X-WEBAUTH stripping on both
    hosts, /api blocked on the git host, correct reverse proxies.
  * Dockerfile/.dockerignore: multi-stage, Node 24, no dev dependencies in the
    runtime stage, non-root UID 1000, WEB_DIST set, secrets ignored by build
    context, upstream images referenced by tag (digests are a release step).
  * CI workflow: parses, installs + typechecks + builds on Node 24 without
    requiring a Docker daemon.

Usage:
    python3 deploy/scripts/validate-deployment.py

Exit code 0 when all checks pass, 1 otherwise.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

try:
    import yaml
except ImportError:  # pragma: no cover - CI installs PyYAML
    sys.exit("validate-deployment: PyYAML is required (python3 -m pip install pyyaml)")

ROOT = Path(__file__).resolve().parents[2]
CHECKS = 0
ERRORS: list[str] = []


def check(condition: object, message: str) -> None:
    """Record a single assertion; keep going so every problem is reported."""
    global CHECKS
    CHECKS += 1
    if not condition:
        ERRORS.append(message)


DIGEST_RE = re.compile(r"^sha256:[a-f0-9]{64}$")
LATEST_RE = re.compile(r"(^|:)latest$")


def check_image_reference(reference: str, where: str) -> None:
    """Accept a pinned tag or a valid @sha256 digest; reject latest/malformed refs.

    Production releases SHOULD pin digests, but a readable tag is allowed in the
    reference stack (the release checklist replaces it). An invented or
    malformed digest is always an error, and `:latest` is never allowed.
    """
    check(bool(reference), f"{where}: image reference is missing")
    if not reference:
        return
    name, _, digest = reference.partition("@")
    check(bool(name.strip()), f"{where}: image name is empty in {reference!r}")
    if digest:
        check(DIGEST_RE.fullmatch(digest) is not None, f"{where}: malformed image digest {digest!r}")
    check(LATEST_RE.search(name) is None, f"{where}: image must not use the 'latest' tag: {reference!r}")


def read(relative: str) -> str:
    path = ROOT / relative
    if not path.is_file():
        ERRORS.append(f"{relative}: file is missing")
        return ""
    return path.read_text(encoding="utf-8")


def load_yaml(relative: str) -> dict:
    text = read(relative)
    if not text:
        return {}
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        ERRORS.append(f"{relative}: invalid YAML: {exc}")
        return {}
    if not isinstance(data, dict):
        ERRORS.append(f"{relative}: top level must be a mapping")
        return {}
    return data


def service_secret_names(service: dict) -> set[str]:
    names = set()
    for secret in service.get("secrets", []) or []:
        if isinstance(secret, str):
            names.add(secret)
        elif isinstance(secret, dict):
            names.add(secret.get("source", ""))
    return names


def check_env_example(compose_text: str, compose: dict) -> None:
    env_text = read(".env.example")
    env_values = {}
    duplicates = set()
    for line in env_text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        match = re.match(r"^([A-Z][A-Z0-9_]*)=(.*)$", line)
        if not match:
            ERRORS.append(f".env.example: cannot parse line: {line!r}")
            continue
        key, value = match.groups()
        if key in env_values:
            duplicates.add(key)
        env_values[key] = value
    check(not duplicates, f".env.example: duplicate keys: {sorted(duplicates)}")

    referenced = set(re.findall(r"\$\{([A-Z_][A-Z0-9_]*)", compose_text))
    top_secrets = compose.get("secrets", {}) or {}
    for secret in top_secrets.values():
        source = secret.get("environment") if isinstance(secret, dict) else None
        if source:
            referenced.add(source)
    missing = sorted(referenced - set(env_values))
    check(not missing, f".env.example: missing variables referenced by compose: {missing}")

    required = {
        "APP_HOST",
        "GIT_HOST",
        "ACME_EMAIL",
        "FORGELITE_IMAGE",
        "PUBLIC_SSH_PORT",
        "POSTGRES_USER",
        "POSTGRES_DB",
        "POSTGRES_PASSWORD",
        "FORGEJO_SECRET_KEY",
        "FORGEJO_JWT_SECRET",
        "FORGELITE_DB_PASSWORD",
        "FORGELITE_DATABASE_URL",
        "OIDC_CLIENT_ID",
        "OIDC_CLIENT_SECRET",
        "SESSION_SECRET",
        "COOKIE_SECURE",
    }
    check(required <= set(env_values), f".env.example: missing required keys: {sorted(required - set(env_values))}")

    for key in required - {"APP_HOST", "GIT_HOST", "ACME_EMAIL", "FORGELITE_IMAGE", "PUBLIC_SSH_PORT", "POSTGRES_USER", "POSTGRES_DB", "COOKIE_SECURE"}:
        value = env_values.get(key, "")
        check(
            value.startswith("replace-with-"),
            f".env.example: {key} must use a replace-with-... placeholder, found {value!r}",
        )
    check(
        env_values.get("COOKIE_SECURE") in {"true", "false"},
        ".env.example: COOKIE_SECURE must be true or false",
    )
    check(
        "replace-with-forgejo-oauth-app-client-id" == env_values.get("OIDC_CLIENT_ID"),
        ".env.example: OIDC_CLIENT_ID must be a placeholder, not a real credential",
    )


def check_compose() -> dict:
    compose_text = read("deploy/compose.yaml")
    compose = load_yaml("deploy/compose.yaml")
    if not compose:
        return {}

    check(compose.get("name") == "forgelite", "compose: top-level name must be 'forgelite' for stable volume names")

    services = compose.get("services", {}) or {}
    for name in ("secrets-preflight", "db", "forgejo", "forgejo-volume-init", "web", "caddy"):
        check(name in services, f"compose: missing required service '{name}'")

    def image(name: str) -> str:
        return str((services.get(name) or {}).get("image", ""))

    check(
        re.search(r":17\.0\.3-rootless$", image("forgejo")) is not None,
        "compose: forgejo must be pinned to the rootless 17.0.3 tag",
    )
    check(image("db").startswith("postgres:17"), "compose: database image must be PostgreSQL 17")
    check(image("caddy").startswith("caddy:2"), "compose: edge image must be Caddy 2")
    runner = services.get("runner", {}) or {}
    check("runner" in services, "compose: optional runner service is missing")
    check("runner" in (runner.get("profiles") or []), "compose: runner must be behind the 'runner' profile")

    for name, service in services.items():
        check_image_reference(str(service.get("image", "")), f"compose: service '{name}'")

    networks = compose.get("networks", {}) or {}
    api = networks.get("api", {}) or {}
    check(api.get("internal") is True, "compose: 'api' network must be internal")
    subnets = [item.get("subnet") for item in ((api.get("ipam") or {}).get("config") or [])]
    check("172.30.0.0/24" in subnets, "compose: 'api' network must use subnet 172.30.0.0/24")
    check((networks.get("data") or {}).get("internal") is True, "compose: 'data' network must be internal")

    # Caddy <-> BFF isolation: private proxy network, fixed Caddy address, and
    # the BFF must not be reachable from the public edge network.
    proxy = networks.get("proxy", {}) or {}
    check(proxy.get("internal") is True, "compose: 'proxy' network must be internal (Caddy <-> BFF only)")
    proxy_subnets = [item.get("subnet") for item in ((proxy.get("ipam") or {}).get("config") or [])]
    check("172.31.0.0/24" in proxy_subnets, "compose: 'proxy' network must use subnet 172.31.0.0/24")

    caddy = services.get("caddy", {}) or {}
    caddy_networks = caddy.get("networks") or {}
    check("edge" in caddy_networks, "compose: Caddy must stay on the 'edge' network for ACME/Forgejo")
    check(
        (caddy_networks.get("proxy") or {}).get("ipv4_address") == "172.31.0.2",
        "compose: Caddy must have the fixed address 172.31.0.2 on the 'proxy' network",
    )

    web = services.get("web", {}) or {}
    web_networks = web.get("networks") or {}
    web_api = web_networks.get("api") or {}
    check(
        web_api.get("ipv4_address") == "172.30.0.10",
        "compose: the BFF must have the fixed address 172.30.0.10 on the 'api' network",
    )
    check("proxy" in web_networks, "compose: the BFF must be reachable by Caddy on the 'proxy' network")
    check("edge" not in web_networks, "compose: the BFF must NOT be on the public 'edge' network (Forgejo/runner could reach it)")
    web_env = web.get("environment", {}) or {}
    check(
        web_env.get("TRUST_PROXY") == "172.31.0.2/32",
        "compose: the BFF must trust X-Forwarded-For only from Caddy's 172.31.0.2/32",
    )
    check(
        web_env.get("DATABASE_URL_FILE") == "/run/secrets/forgelite_database_url",
        "compose: the BFF must receive its PostgreSQL session-store URL via DATABASE_URL_FILE",
    )
    check(
        ((web.get("depends_on") or {}).get("db") or {}).get("condition") == "service_healthy",
        "compose: the BFF must wait for a healthy database (session store)",
    )
    check(
        "proxy" not in ((services.get("forgejo") or {}).get("networks") or {}),
        "compose: Forgejo must not be on the Caddy<->BFF proxy network",
    )
    check(
        "proxy" not in ((services.get("runner") or {}).get("networks") or {}),
        "compose: the runner must not be on the Caddy<->BFF proxy network",
    )

    # Fail-closed secret preflight: all seven secrets validated before anything
    # exposed starts.
    preflight = services.get("secrets-preflight", {}) or {}
    preflight_secrets = service_secret_names(preflight)
    check(
        preflight_secrets
        == {
            "postgres_password",
            "forgejo_secret_key",
            "forgejo_jwt_secret",
            "forgelite_db_password",
            "forgelite_database_url",
            "session_secret",
            "oidc_client_secret",
        },
        "compose: secrets-preflight must receive all seven secrets",
    )
    check(preflight.get("restart") == "no", "compose: secrets-preflight must be a one-shot service (restart: no)")
    check(preflight.get("network_mode") == "none", "compose: secrets-preflight needs no network (network_mode: none)")
    entrypoint_text = " ".join(str(part) for part in (preflight.get("entrypoint") or []))
    check("preflight-secrets.sh" in entrypoint_text, "compose: secrets-preflight must run deploy/scripts/preflight-secrets.sh")
    preflight_volumes = [str(volume) for volume in (preflight.get("volumes") or [])]
    check(
        any("preflight-secrets.sh" in volume and volume.endswith(":ro") for volume in preflight_volumes),
        "compose: secrets-preflight must mount preflight-secrets.sh read-only",
    )
    for name in ("db", "forgejo", "web", "caddy"):
        depends = (services.get(name) or {}).get("depends_on", {}) or {}
        check(
            (depends.get("secrets-preflight") or {}).get("condition") == "service_completed_successfully",
            f"compose: service '{name}' must wait for secrets-preflight success",
        )

    forgejo = services.get("forgejo", {}) or {}
    forgejo_env = forgejo.get("environment", {}) or {}
    check(
        forgejo_env.get("FORGEJO__security__REVERSE_PROXY_TRUSTED_PROXIES") == "172.30.0.10/32",
        "compose: Forgejo must trust reverse-proxy API auth only from 172.30.0.10/32",
    )
    check(
        str(forgejo_env.get("FORGEJO__service__ENABLE_REVERSE_PROXY_AUTHENTICATION_API")) == "true",
        "compose: Forgejo reverse-proxy API authentication must be enabled",
    )
    check(
        str(forgejo_env.get("FORGEJO__repository__ROOT")) == "/repositories",
        "compose: Forgejo repository ROOT must be the dedicated /repositories volume",
    )
    check(
        forgejo_env.get("FORGEJO__database__PASSWD_URI") == "file:/run/secrets/postgres_password",
        "compose: Forgejo database password must come from the documented PASSWD_URI file: secret",
    )
    check(
        forgejo_env.get("FORGEJO__security__SECRET_KEY_URI") == "file:/run/secrets/forgejo_secret_key",
        "compose: Forgejo SECRET_KEY must come from the documented SECRET_KEY_URI file: secret",
    )
    check(
        forgejo_env.get("FORGEJO__oauth2__JWT_SECRET_URI") == "file:/run/secrets/forgejo_jwt_secret",
        "compose: Forgejo OAuth2 JWT secret must come from the documented JWT_SECRET_URI file: secret",
    )
    check(
        forgejo_env.get("FORGEJO__oauth2__JWT_SIGNING_ALGORITHM") == "RS256",
        "compose: Forgejo id_token signing algorithm must be pinned (RS256)",
    )
    check(
        not any(key.endswith("_FILE") for key in forgejo_env),
        "compose: Forgejo configuration does not support *_FILE keys; use the documented *_URI keys",
    )

    forgejo_ports = [str(port) for port in (forgejo.get("ports") or [])]
    check(
        not any("3000" in port for port in forgejo_ports),
        "compose: Forgejo's HTTP/API port 3000 must never be published",
    )
    check(
        any(port.endswith(":2222") for port in forgejo_ports) and len(forgejo_ports) == 1,
        "compose: only the Forgejo SSH port (2222) may be published",
    )
    check(not web.get("ports"), "compose: the BFF must not publish ports; only Caddy is public")
    web_build_args = (web.get("build", {}) or {}).get("args", {}) or {}
    check(
        str(web_build_args.get("VITE_LIVE_API", "")).lower() == "true",
        "compose: the production web build must set VITE_LIVE_API=true",
    )
    caddy_ports = " ".join(str(port) for port in ((services.get("caddy") or {}).get("ports") or []))
    check("80:80" in caddy_ports and "443:443" in caddy_ports, "compose: Caddy must publish 80/443")

    forgejo_volumes = [str(volume) for volume in (forgejo.get("volumes") or [])]
    check(
        any("forgejo-data:/var/lib/gitea" in volume for volume in forgejo_volumes),
        "compose: forgejo-data must be mounted at /var/lib/gitea (config, LFS, attachments)",
    )
    check(
        any("forgejo-repositories:/repositories" in volume for volume in forgejo_volumes),
        "compose: forgejo-repositories must be mounted at /repositories for Forgejo",
    )

    web_volumes = [str(volume) for volume in (web.get("volumes") or [])]
    check(
        not any("forgejo-repositories" in volume for volume in web_volumes),
        "compose: the BFF must not mount forgejo-repositories until a blame/index worker consumes it",
    )
    check(
        not any("forgejo-data" in volume for volume in web_volumes),
        "compose: forgejo-data must NEVER be mounted into the BFF",
    )

    forgejo_depends = forgejo.get("depends_on", {}) or {}
    check(
        (forgejo_depends.get("db") or {}).get("condition") == "service_healthy",
        "compose: Forgejo must wait for a healthy database",
    )
    check(
        (forgejo_depends.get("forgejo-volume-init") or {}).get("condition")
        == "service_completed_successfully",
        "compose: Forgejo must wait for the repository volume ownership init",
    )
    check(
        ((web.get("depends_on") or {}).get("forgejo") or {}).get("condition") == "service_healthy",
        "compose: the BFF must wait for a healthy Forgejo",
    )

    for name in ("db", "forgejo", "web"):
        check("healthcheck" in (services.get(name) or {}), f"compose: service '{name}' needs a healthcheck")
    for name in ("db", "forgejo", "web", "caddy"):
        check(
            (services.get(name) or {}).get("restart") == "unless-stopped",
            f"compose: service '{name}' needs a restart policy",
        )

    check(
        {"session_secret", "oidc_client_secret", "forgelite_database_url"} <= service_secret_names(web),
        "compose: the BFF must receive session_secret, oidc_client_secret and forgelite_database_url",
    )
    check(
        {"postgres_password", "forgejo_secret_key", "forgejo_jwt_secret"}
        <= service_secret_names(forgejo),
        "compose: Forgejo must receive the database, SECRET_KEY and JWT secrets",
    )
    db = services.get("db", {}) or {}
    check(
        {"postgres_password", "forgelite_db_password"} <= service_secret_names(db),
        "compose: PostgreSQL must receive its superuser and BFF database secrets",
    )
    db_env = db.get("environment", {}) or {}
    check(
        db_env.get("FORGELITE_DB_PASSWORD_FILE") == "/run/secrets/forgelite_db_password",
        "compose: PostgreSQL must receive the BFF database password for the first-boot init script",
    )
    check(
        any("postgres/init" in str(volume) for volume in (db.get("volumes") or [])),
        "compose: PostgreSQL must mount the first-boot init script that creates the BFF database/role",
    )

    top_secrets = compose.get("secrets", {}) or {}
    for name in (
        "postgres_password",
        "forgejo_secret_key",
        "forgejo_jwt_secret",
        "forgelite_db_password",
        "forgelite_database_url",
        "session_secret",
        "oidc_client_secret",
    ):
        secret = top_secrets.get(name)
        check(isinstance(secret, dict) and "environment" in secret, f"compose: secret '{name}' must have a source")
        check(
            not (isinstance(secret, dict) and "file" in secret and str(secret.get("file", "")).strip() == ""),
            f"compose: secret '{name}' must not point at an empty file path",
        )

    # No literal credentials in the compose file.
    check(
        not re.search(r"(?m)^\s*(POSTGRES_PASSWORD|FORGEJO_SECRET_KEY|SESSION_SECRET|OIDC_CLIENT_SECRET):\s*(?!.*\$\{)", compose_text),
        "compose: credentials must be supplied through secrets, never as literal environment values",
    )

    check_env_example(compose_text, compose)
    return compose


def check_caddyfile() -> None:
    caddy = read("deploy/Caddyfile")
    for host in ("{$APP_HOST}", "{$GIT_HOST}"):
        check(host in caddy, f"Caddyfile: missing site for {host}")
    check(caddy.count("request_header -X-WEBAUTH-USER") >= 2, "Caddyfile: X-WEBAUTH-USER must be stripped on both hosts")
    check(caddy.count("request_header -X-WEBAUTH-EMAIL") >= 2, "Caddyfile: X-WEBAUTH-EMAIL must be stripped on both hosts")
    check(
        caddy.count("request_header -X-WEBAUTH-FULLNAME") >= 2,
        "Caddyfile: X-WEBAUTH-FULLNAME must be stripped on both hosts",
    )
    check(caddy.count("encode zstd gzip") >= 2, "Caddyfile: compression must be enabled on both hosts")
    check("Strict-Transport-Security" in caddy, "Caddyfile: HSTS header is missing")
    check("Content-Security-Policy" in caddy, "Caddyfile: app host needs a Content-Security-Policy")
    check("reverse_proxy web:8787" in caddy, "Caddyfile: the app host must proxy to web:8787")
    check("reverse_proxy forgejo:3000" in caddy, "Caddyfile: the git host must proxy to forgejo:3000")
    check(
        re.search(r"@forgejoApi path /api( /api/\*)?", caddy) is not None and "respond @forgejoApi 404" in caddy,
        "Caddyfile: /api must be blocked with a 404 on the git host",
    )
    check(
        "rate limit" in caddy.lower(),
        "Caddyfile: document that stock Caddy has no rate limiter (BFF enforces limits)",
    )


def check_dockerfile_and_context() -> None:
    dockerfile = read("Dockerfile")
    check(
        re.search(r"(?m)^ARG NODE_IMAGE=node:24-", dockerfile) is not None,
        "Dockerfile: base image must be pinned to the Node 24 major tag",
    )
    check(dockerfile.count("FROM ${NODE_IMAGE}") >= 3, "Dockerfile: expected multi-stage build (build, prod-deps, runtime)")
    check("npm ci" in dockerfile, "Dockerfile: dependencies must be installed with npm ci")
    check("npm ci --omit=dev" in dockerfile, "Dockerfile: the runtime dependency tree must omit dev dependencies")
    check("npm run build" in dockerfile, "Dockerfile: web and API workspaces must be built")
    check(
        re.search(r"(?m)^ARG VITE_LIVE_API=true$", dockerfile) is not None,
        "Dockerfile: the SPA must be built in live mode (ARG VITE_LIVE_API=true)",
    )
    build_section = dockerfile.split("RUN npm run build", 1)[0]
    check(
        re.search(r"(?m)^ENV VITE_LIVE_API=\$\{VITE_LIVE_API\}$", build_section) is not None,
        "Dockerfile: VITE_LIVE_API must be exported before the web build runs",
    )
    check("USER node" in dockerfile, "Dockerfile: the runtime stage must run as the non-root node user (UID 1000)")
    check("WEB_DIST=/app/apps/web/dist" in dockerfile, "Dockerfile: WEB_DIST must point at the built SPA")
    check("apps/api/dist/server.js" in dockerfile, "Dockerfile: the image must start the built API server")
    check(re.search(r"(?m)^ENTRYPOINT ", dockerfile) is not None, "Dockerfile: a secret-mapping ENTRYPOINT is missing")
    node_image_match = re.search(r"(?m)^ARG NODE_IMAGE=(\S+)$", dockerfile)
    if node_image_match:
        check_image_reference(node_image_match.group(1), "Dockerfile: ARG NODE_IMAGE")
    for line in dockerfile.splitlines():
        tokens = line.strip().split()
        if not tokens or tokens[0] == "#":
            continue
        if tokens[0].upper() == "FROM":
            reference = next((token for token in tokens[1:] if not token.startswith("--")), "")
            if "${" not in reference:
                check_image_reference(reference, "Dockerfile: FROM")

    dockerignore = read(".dockerignore")
    for pattern in ("node_modules", ".env", "**/dist"):
        check(pattern in dockerignore, f".dockerignore: expected exclusion for {pattern!r}")
    check(
        "deploy/docker-entrypoint.sh" not in dockerignore,
        ".dockerignore: deploy/docker-entrypoint.sh must stay in the build context",
    )


def check_ci() -> None:
    workflow = load_yaml(".github/workflows/ci.yml")
    jobs = workflow.get("jobs", {}) or {}
    check("build" in jobs, "ci.yml: missing 'build' job")
    check("production-image" in jobs, "ci.yml: missing 'production-image' build/smoke-test job")
    check("deployment-config" in jobs, "ci.yml: missing 'deployment-config' validator job")

    build = jobs.get("build", {}) or {}
    steps = [step for step in (build.get("steps") or []) if isinstance(step, dict)]
    run_text = "\n".join(str(step.get("run", "")) for step in steps)
    check("ubuntu-latest" in str(build.get("runs-on", "")), "ci.yml: build job must run on ubuntu-latest")
    check("npm ci" in run_text, "ci.yml: build job must run 'npm ci'")
    check("npm run typecheck" in run_text, "ci.yml: build job must run typecheck")
    check("npm run build" in run_text, "ci.yml: build job must build the workspaces")
    setup_node = next(
        (step for step in steps if str(step.get("uses", "")).startswith("actions/setup-node")),
        None,
    )
    node_version = str(((setup_node or {}).get("with") or {}).get("node-version", "")).strip().strip('"')
    check(setup_node is not None, "ci.yml: build job must set up Node with actions/setup-node")
    check(node_version == "24", f"ci.yml: build job must use Node 24, found {node_version!r}")
    check(
        not re.search(r"\b(docker build|docker run|docker compose up|docker pull)\b", run_text),
        "ci.yml: the build job must not require a Docker daemon",
    )

    image_job = jobs.get("production-image", {}) or {}
    image_steps = [step for step in (image_job.get("steps") or []) if isinstance(step, dict)]
    image_run_text = "\n".join(str(step.get("run", "")) for step in image_steps)
    check(
        "ubuntu-latest" in str(image_job.get("runs-on", "")),
        "ci.yml: production-image job must run on ubuntu-latest",
    )
    check("docker build" in image_run_text, "ci.yml: production-image job must run 'docker build'")
    check(
        "docker run" in image_run_text and "/api/health" in image_run_text,
        "ci.yml: production-image job must smoke-test the container health endpoint",
    )
    check(
        "'/assets/'" in image_run_text or '"/assets/"' in image_run_text,
        "ci.yml: production-image job must assert the static SPA bundle is served",
    )
    check(
        "LiveRoot" in image_run_text and "node_modules/react" in image_run_text,
        "ci.yml: production-image job must verify live-mode bundle and scoped production dependencies",
    )

    deploy_job = jobs.get("deployment-config", {}) or {}
    deploy_steps = [step for step in (deploy_job.get("steps") or []) if isinstance(step, dict)]
    deploy_run_text = "\n".join(str(step.get("run", "")) for step in deploy_steps)
    check(
        "validate-deployment.py" in deploy_run_text,
        "ci.yml: deployment-config job must run deploy/scripts/validate-deployment.py",
    )


def check_scripts() -> None:
    shell = shutil.which("sh")
    if not shell:
        return
    for relative in (
        "deploy/docker-entrypoint.sh",
        "deploy/postgres/init/01-create-forgelite-db.sh",
        "deploy/scripts/preflight-secrets.sh",
    ):
        check((ROOT / relative).is_file(), f"{relative}: file is missing")
        if (ROOT / relative).is_file():
            result = subprocess.run(
                [shell, "-n", str(ROOT / relative)],
                capture_output=True,
                text=True,
                check=False,
            )
            check(result.returncode == 0, f"{relative}: shell syntax error: {result.stderr.strip()}")

    entrypoint_script = read("deploy/docker-entrypoint.sh")
    check(
        "file_env DATABASE_URL" in entrypoint_script,
        "deploy/docker-entrypoint.sh: must map DATABASE_URL_FILE to DATABASE_URL",
    )

    # Functional test of the fail-closed secret preflight (good and bad input).
    preflight = ROOT / "deploy/scripts/preflight-secrets.sh"
    if not preflight.is_file():
        return

    good_secrets = {
        "postgres_password": "correct-horse-battery-staple-1",
        "forgejo_secret_key": "a" * 32,
        "forgejo_jwt_secret": "A" * 20 + "-" + "b" * 11 + "_" + "c" * 10,  # 43 chars
        "forgelite_db_password": "correct-horse-battery-staple-2",
        "forgelite_database_url": "postgres://forgelite_app:correct-horse-battery-staple-2@db:5432/forgelite",
        "session_secret": "correct-horse-battery-staple-3",
        "oidc_client_secret": "correct-horse-battery-staple-4",
    }

    def run_preflight(directory: Path, overrides: dict | None = None, remove: str | None = None) -> int:
        values = dict(good_secrets)
        if overrides:
            values.update(overrides)
        for name, value in values.items():
            (directory / name).write_text(value, encoding="utf-8")
        if remove:
            (directory / remove).unlink()
        env = dict(os.environ)
        env["SECRETS_DIR"] = str(directory)
        result = subprocess.run(
            [shell, str(preflight)],
            capture_output=True,
            text=True,
            check=False,
            env=env,
        )
        return result.returncode

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        check(run_preflight(tmp) == 0, "preflight-secrets.sh must accept valid secret files")
        check(
            run_preflight(tmp, overrides={"session_secret": "replace-with-openssl-rand-base64-48"}) != 0,
            "preflight-secrets.sh must reject .env.example placeholders",
        )
        check(
            run_preflight(tmp, overrides={"oidc_client_secret": ""}) != 0,
            "preflight-secrets.sh must reject empty secrets",
        )
        check(
            run_preflight(tmp, remove="postgres_password") != 0,
            "preflight-secrets.sh must reject missing secret files",
        )
        check(
            run_preflight(tmp, overrides={"forgejo_jwt_secret": "not-valid-base64+/="}) != 0,
            "preflight-secrets.sh must reject a malformed Forgejo JWT secret",
        )
        check(
            run_preflight(tmp, overrides={"forgelite_database_url": "replace-with-postgres-url"}) != 0,
            "preflight-secrets.sh must reject a placeholder BFF database URL",
        )
        check(
            run_preflight(tmp, overrides={"forgelite_database_url": "mysql://forgelite_app:pw@db:3306/forgelite"}) != 0,
            "preflight-secrets.sh must reject a non-PostgreSQL BFF database URL",
        )
        check(
            run_preflight(tmp, overrides={"forgelite_database_url": "postgres://forgelite_app:pw@db:5432"}) != 0,
            "preflight-secrets.sh must reject a BFF database URL without a database name",
        )


def check_docs() -> None:
    for relative in (
        "deploy/README.md",
        "docs/runbooks/local-dev.md",
        "docs/runbooks/backup-restore.md",
    ):
        text = read(relative)
        check(bool(text.strip()), f"{relative}: must not be empty")

    readme = read("deploy/README.md")
    caddy = read("deploy/Caddyfile")
    compose = read("deploy/compose.yaml")
    # Health endpoint names must match the API routes.
    check("/api/health/upstream" in readme, "README: must document /api/health/upstream")
    check(
        re.search(r"(?<!api)/health/upstream", readme) is None,
        "README: /health/upstream is wrong; the BFF route is /api/health/upstream",
    )
    check(
        "BFF process + BFF database" not in readme,
        "README: /api/ready checks the session store, not a BFF database",
    )
    check("session store" in readme and "in-memory" in readme, "README: /api/ready claim must match the session-store implementation")
    # Rate-limit claims must match the in-memory per-process limiter.
    check(
        "in-memory" in readme and "fixed-window" in readme,
        "README: rate-limit claims must describe the actual in-memory limiter",
    )
    check(
        "per-user/IP/route limits" not in caddy,
        "Caddyfile: do not claim rate limiting beyond the BFF's in-memory limiter",
    )
    check("in-memory fixed-window" in caddy, "Caddyfile: rate-limit note must match the BFF implementation")
    # JWT_SECRET role + algorithm pinning must be documented truthfully.
    check("general signing secret" in readme, "README: JWT_SECRET must be documented as Forgejo's general signing secret")
    check("RS256" in readme, "README: id_token signing algorithm pinning (RS256) must be documented")
    # Digest pinning claims must allow (and validate) digests instead of banning them.
    check("digest" in readme.lower(), "README: must document digest pinning")
    check("@sha256:<digest>" in compose, "compose: must keep the replace-with-digest reminder for release pinning")
    # Durable PostgreSQL session-store wiring must be documented consistently.
    check("FORGELITE_DATABASE_URL" in readme, "README: must document FORGELITE_DATABASE_URL")
    check(
        "PostgreSQL" in readme and "durable" in readme,
        "README: must describe PostgreSQL-backed durable sessions",
    )
    check("DATABASE_URL_FILE" in readme, "README: must document the DATABASE_URL_FILE secret mapping")
    backup = read("docs/runbooks/backup-restore.md")
    check(
        "DATABASE_URL" in backup or "PostgreSQL-backed" in backup,
        "backup runbook: must reflect the active PostgreSQL-backed BFF session store",
    )
    local_dev = read("docs/runbooks/local-dev.md")
    check(
        "DATABASE_URL" in local_dev and "in-memory" in local_dev,
        "local-dev runbook: must describe the PostgreSQL store and the in-memory fallback",
    )


def main() -> int:
    check_compose()
    check_caddyfile()
    check_dockerfile_and_context()
    check_ci()
    check_scripts()
    check_docs()

    if ERRORS:
        print(f"validate-deployment: FAILED ({len(ERRORS)} problem(s) across {CHECKS} checks)\n")
        for error in ERRORS:
            print(f"  - {error}")
        return 1

    print(f"validate-deployment: OK ({CHECKS} checks passed)")
    print("  note: `docker compose config` and the Caddyfile runtime check need Docker/Caddy,")
    print("        which are not required here; run them on the deployment host.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
