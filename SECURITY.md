# Security policy

The latest 0.1.x release is supported. Security fixes take priority over new
checks. Dependency and resource-limit changes require regression tests.

Report vulnerabilities through GitHub's **Report a vulnerability** feature
for `sedataydinn/seo-audit-cli` once its maintainers enable private reporting.
Until that channel is available, contact a maintainer privately through their
published GitHub profile. Do not put exploit details or sensitive URLs in a
public issue. Include the version, minimal synthetic reproduction, impact,
and suggested mitigation. Never include credentials or customer data.

Audit sites you own or are authorized to inspect. URL/DNS and resource
protections reduce risk; they are not an operating-system sandbox. Keep Node.js
and dependencies updated. This CLI does not authenticate to sites, execute
page scripts, resolve JSON-LD contexts, use paid APIs, or send audit reports to
a service. DNS and HTTP requests go directly to the audited site. Reports may
contain sensitive URL paths; review them before sharing.
