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

import re
import shutil
import subprocess
import sys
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
    for name in ("db", "forgejo", "forgejo-volume-init", "web", "caddy"):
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
        check(
            "sha256:" not in str(service.get("image", "")),
            f"compose: service '{name}' must carry a readable tag, not an invented digest",
        )

    networks = compose.get("networks", {}) or {}
    api = networks.get("api", {}) or {}
    check(api.get("internal") is True, "compose: 'api' network must be internal")
    subnets = [item.get("subnet") for item in ((api.get("ipam") or {}).get("config") or [])]
    check("172.30.0.0/24" in subnets, "compose: 'api' network must use subnet 172.30.0.0/24")
    check((networks.get("data") or {}).get("internal") is True, "compose: 'data' network must be internal")

    web = services.get("web", {}) or {}
    web_api = (web.get("networks") or {}).get("api") or {}
    check(
        web_api.get("ipv4_address") == "172.30.0.10",
        "compose: the BFF must have the fixed address 172.30.0.10 on the 'api' network",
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
        "forgejo-repositories:/repositories:ro" in web_volumes,
        "compose: the BFF must mount forgejo-repositories at /repositories read-only",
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
        {"session_secret", "oidc_client_secret"} <= service_secret_names(web),
        "compose: the BFF must receive session_secret and oidc_client_secret",
    )
    check(
        {"postgres_password", "forgejo_secret_key", "forgejo_jwt_secret"}
        <= service_secret_names(forgejo),
        "compose: Forgejo must receive the database, SECRET_KEY and JWT secrets",
    )
    check(
        {"postgres_password", "forgelite_db_password"} <= service_secret_names(services.get("db", {}) or {}),
        "compose: PostgreSQL must receive its superuser and BFF database secrets",
    )

    top_secrets = compose.get("secrets", {}) or {}
    for name in (
        "postgres_password",
        "forgejo_secret_key",
        "forgejo_jwt_secret",
        "forgelite_db_password",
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
    for line in dockerfile.splitlines():
        stripped = line.strip()
        if stripped.startswith("#"):
            continue  # comments document how to pin a real digest at release time
        check(
            "sha256:" not in stripped,
            f"Dockerfile: do not invent image digests; pin real digests at release time: {stripped!r}",
        )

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


def check_scripts() -> None:
    shell = shutil.which("sh")
    if not shell:
        return
    for relative in (
        "deploy/docker-entrypoint.sh",
        "deploy/postgres/init/01-create-forgelite-db.sh",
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


def check_docs() -> None:
    for relative in (
        "deploy/README.md",
        "docs/runbooks/local-dev.md",
        "docs/runbooks/backup-restore.md",
    ):
        text = read(relative)
        check(bool(text.strip()), f"{relative}: must not be empty")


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
