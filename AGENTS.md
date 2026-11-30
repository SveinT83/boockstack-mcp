# Codex production plan update 2026-11-30

Read [the repository production plan](docs/mcp-production-plan.md) before planning or changing MCP integration, authentication, routing or deployment. When Svein says “update according to the new plan”, use that file as the self-contained implementation brief.

The selected final architecture uses LiteLLM as the shared gateway for Agentkontoret/PaperClip AND future ChatGPT plugins. Older direct-only/no-LiteLLM/removal statements below are historical where they conflict with that routing decision. Preserve their security, native-permission, customer-isolation and operational restrictions. Existing direct clients remain compatible until separately migrated. This documentation change does not activate runtime permissions or deploy new authentication.

## Project context

Preserve issuer+subject-bound encrypted BookStack API credentials, content permissions, scope checks, correlation and no admin fallback. Add explicitly registered machine principal bindings to suitably scoped native BookStack accounts; browser personal-token setup remains for people, not mandatory per agent. The installed API cannot prove token owner via /api/system: never claim it does or grant user administration to compensate. Preserve SQLite/keyring recovery and write-conflict/unknown-outcome limitations. Human ChatGPT entry is ultimately LiteLLM; retain the current direct plugin until separately migrated. Read README.md and docs/production-checklist.md. Stable display name: BookStack – Production.
