# Rebrand: ForgeLite → OpenGit

**Date:** 15 December 2026  
**Decision:** Rename the product and repository to **OpenGit**.

## Why OpenGit

The three candidates were checked for existing use:

- **Gitter** — a well-known Matrix/Element chat product (formerly Gitter.im), plus
  multiple GitHub projects. Strong trademark/brand collision; rejected.
- **Gitman** — used by several Git dependency managers, TUI repository managers
  and file-sync tools; generic and ambiguous (Git + man); rejected.
- **OpenGit** — descriptive of a self-hosted, open Git platform; no active
  product with meaningful mindshare in this category; the `opengit` GitHub
  handle is held by an unrelated small account but **martintondel02/opengit**
  was available, and `opengit.com` was unregistered when checked.

OpenGit keeps the existing forge-orange visual language and uses an `O` + commit
node mark. It remains a product surface over **unmodified Forgejo**, not a fork.

## What changed

| Area | ForgeLite | OpenGit |
|---|---|---|
| Repository | `martintondel02/forgelite` | `martintondel02/opengit` |
| Product name | ForgeLite | OpenGit |
| npm packages | `@forgelite/*` | `@opengit/*` |
| Session / OIDC cookies | `forgelite_session`, `forgelite_oidc` | `opengit_session`, `opengit_oidc` |
| BFF tables | `forgelite_session`, `forgelite_review_thread_resolution` | `opengit_session`, `opengit_review_thread_resolution` |
| Deployment secrets | `forgelite_db_password`, `forgelite_database_url` | `opengit_db_password`, `opengit_database_url` |
| Deployment env | `FORGELITE_*` | `OPENGIT_*` |
| Default image | `forgelite/web` | `opengit/web` |
| Spec/runbook paths | `FORGELITE_*` | `OPENGIT_*` |

`Forgejo` is an independent upstream project and keeps its own name, license
and trademarks. OpenGit does not claim affiliation with Forgejo or with any
unrelated OpenGit project.

## Migrating an existing local deployment

There is no compatibility shim; this is a pre-1.0 breaking rename. To preserve
existing data:

1. Stop the stack.
2. Rename the PostgreSQL database/role (or update the secret URL) to the new
   `OPENGIT_DB_*` values.
3. In the BFF database, rename the tables:
   ```sql
   alter table forgelite_session rename to opengit_session;
   alter table forgelite_review_thread_resolution rename to opengit_review_thread_resolution;
   ```
4. Replace `FORGELITE_*` variables and secrets with `OPENGIT_*` equivalents.
5. Restart. Existing browser cookies are invalidated because the cookie names
   changed; users sign in again.

Old GitHub release tags and URLs on `martintondel02/forgelite` continue to
redirect to the new repository after GitHub's rename.
