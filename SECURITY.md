# Reporting a security issue

Please [report a vulnerability privately on GitHub](https://github.com/nexu-io/opentv/security/advisories/new).
Please keep vulnerability details out of public issues, pull requests,
and community chat. Sign in to GitHub to use the private reporting form.
GitHub private vulnerability reporting is the only reporting channel.

Include the affected version or commit, operating system, installation method,
expected and observed behavior, impact, and a minimal reproduction using
synthetic data. Remove access tokens, project files, prompts, private media,
local paths, and account details. Never attach a full profile or environment
dump. Revoke exposed credentials through the issuing service immediately.

Please indicate whether the issue affects the desktop app, local server, MCP,
a bundled component, or a specific integration. Reports about current source
and published builds are welcome. We will assess affected versions during
triage. Please coordinate public disclosure with the maintainers.

## Supported versions

| Version | Security fixes |
| --- | --- |
| Latest stable release | Yes |
| Older stable releases | No. Update to the latest stable release. |
| Test-channel builds (`-test.N`) | No. They are superseded by the next build. |

## Response process

1. We aim to acknowledge a report within 5 business days.
2. We aim to share an initial assessment, including severity and affected
   versions, within 10 business days. We may ask for more details in the
   private advisory.
3. While a fix is in progress, we aim to post status updates in the advisory
   at least every 14 days.
4. We aim to ship the fix in a stable release, then publish the GitHub
   security advisory and request a CVE when one applies. Reporters are
   credited unless they ask not to be.

Reports that are out of scope, cannot be reproduced, or describe intended
behavior are closed in the advisory with an explanation.
