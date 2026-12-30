# Security policy

## Report a concern privately

Use [GitHub private vulnerability reporting](https://github.com/Echo-Scorpion/pcmrp-companion/security/advisories/new). In a public issue or pull request, omit sensitive details, workarounds that reveal private configuration and links to confidential records. If the reporting form is unavailable, ask for a private contact route without describing the problem publicly.

Include the affected commit or release, application mode and operating system. Describe the expected boundary and the behavior you observed using a small fictional case. State whether the concern involves a preview, stored records, an installer or a running service. Do not attach real records, credentials, certificates, private logs or screenshots of employee information.

## Scope

The current `main` branch and latest source preview are the starting points for investigation. Identify any older revision you depend on. There is no long-term support schedule or guaranteed response time. Maintainers will check the report privately and coordinate a correction and disclosure where appropriate.

## Local use

Keep sample runs isolated. Use a disposable database and a non-production workspace. Leave existing sites, hardware, update settings, certificates and identities untouched. Build and deployment checks require their own authorization. Source test results alone cannot certify an installer or qualify a production rollout.
