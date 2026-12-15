# Security policy

ForgeLite is pre-release software. Please do not open public issues for suspected vulnerabilities.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting on this repository:

**https://github.com/martintondel02/forgelite/security/advisories/new**

Include the affected commit/version, a minimal reproduction, the security impact, and any suggested mitigation. If GitHub private reporting is unavailable, contact the repository owner directly.

## Scope

Relevant areas include authentication and session handling, the Forgejo identity-header boundary, repository authorisation, webhook relay and SSRF protections, PAT handling, cache permission isolation, and runner isolation.

## Expectations

- Acknowledge reports within 2 business days.
- Triage and agree a disclosure timeline with the reporter.
- Do not include secrets, access tokens, private code or customer data in reports.
