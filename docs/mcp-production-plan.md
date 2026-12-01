# MCP production target and Codex handoff

Decision owner: Svein Tore. Date: 2026-11-30. Status: approved target architecture; not evidence of implementation or deployment.

## Governing decision

LiteLLM is the common gateway for all new MCP client integrations, including Agentkontoret/PaperClip and future ChatGPT plugins. Models also use LiteLLM where applicable. The final tool route is client -> LiteLLM -> system MCP -> supported system API. A future ChatGPT plugin connects to LiteLLM rather than registering a separate direct backend MCP connection. Preserve existing direct/personal clients during the transition; this decision does not authorize breaking or removing them.

This target supersedes earlier "no LiteLLM", "direct-only" or "remove LiteLLM" architectural instructions for these new integrations. Preserve existing security boundaries, customer isolation, native permissions, write switches, audit, data and historical evidence. The current documentation task changes instructions only; it does not grant live system access or activate new machine accounts, OAuth clients, runtime flags, permissions or deployments.

Canonical decision record: https://chatgpt.com/space/page_9276c58bf9b4819198e1880a0505e0a1
This file is a self-contained repository snapshot so Codex on devbox does not require access to ChatGPT Areas to implement the plan.

## Required final behavior

- Use stable, named MCP endpoints and Streamable HTTP over verified HTTPS. Preserve protocol negotiation, initialization, list/call behavior and current Host/Origin protections. Private upstream routes may use explicitly protected loopback/tunnels with a documented trust boundary; do not publish raw internal HTTP.
- Register each logical backend once in LiteLLM; reuse it through grants. Display names follow "System – Area – Production" or "System – Production", with Test clearly separated. Use stable machine-safe IDs within actual gateway/tool naming limits. Version numbers belong in technical metadata, not aliases such as System 1/2/3, latest or temporary.
- Keep one service per system unless distinct trust or runtime boundaries justify more. Domain-specific endpoints may share code. Do not create a container or MCP registration per agent simply to separate identity.
- Human access uses personal OAuth and the organization's MFA. Unattended agents use distinct machine identities, not a collection of human browser sessions requiring recurring MFA.
- Prefer Keycloak-issued short-lived machine tokens using client credentials where the installed gateway/client supports it. LiteLLM obtains new access tokens automatically; the MCP validates issuer, audience/resource, signature or introspection, lifetime and scopes. Client credentials normally obtains a new token, not a human refresh grant. Do not build a custom token issuer by default.
- Separate client-to-LiteLLM authentication, LiteLLM-to-MCP authentication and MCP-to-native-system credentials. A Keycloak token is not automatically valid at the native API. Scope each native credential independently and keep it in protected storage outside Git, prompts and logs.
- A shared gateway service token identifies the gateway only. Preserve the actual verified caller with per-agent credentials or a supported, validated delegation/token-exchange design. Never trust free-text agent names, caller-supplied user IDs, email or unsigned identity headers. Reject unsupported identity mappings rather than falling back to an administrator.
- Each agent remains individually identifiable at PaperClip/LiteLLM. Department grants can group policy. Department native accounts are an exception for limited-consequence access with identical rights and reliable agent-to-action correlation. Preserve stricter project/native account requirements; high-impact operations require appropriately distinct identities where supported.
- Enforce permissions at execution, including customer/resource boundaries and direct calls to hidden tools. Gateway catalog filtering and MCP annotations are not authorization. Native permissions remain authoritative in addition to adapter policy.
- Keep stable tools with typed schemas, clear side effects and understandable results. Return affected-object or operation references and distinguish denied, queued, complete, partial and unknown outcomes. Never automatically replay an uncertain write. Use idempotency and status/readback where the native API supports them; do not invent unavailable native guarantees.
- Audit verified actor, task/run correlation, target customer/resource, operation and safe outcome. Never log credentials or unnecessary private payloads. Document revocation latency and stop new calls after effective revocation; in-flight operations require outcome reconciliation.
- Store owner, endpoint, purpose, environment, auth method, secret reference, grants, dependencies, lifecycle and rotation status in a connection register. Reuse and update existing connections; temporary migration/test entries have an owner and cleanup date. Verify dependencies before removal.
- Monitor gateway/backend availability and authentication failures. Preserve backup/recovery and out-of-VM alerting. Runtime, dependency versions and compatibility are explicit configuration, not assumptions from current online documentation.

## When the user says "update according to the new plan"

Read this file, AGENTS.md and existing project architecture/authentication documentation. Inspect the installed SDK/transport and actual credential flow, then implement the approved final behavior in this repository within the requested scope. Adapt existing code rather than replacing native security with a generic shared key. Record exact gaps and dependencies instead of labeling a nonfunctional integration ready.

This is the production target, not an instruction to start a pilot or implement only one demonstration path. Testing, migration and rollout plans are maintained separately. Existing project verification requirements still apply when implementation is requested. A source-only request does not itself authorize native grants, real writes, replacing live routing or deleting old connections.

Keep statuses separate: required, implemented, configured, deployed and functionally verified. Do not turn this decision, a catalog listing or a past test into evidence of current authenticated production behavior. The architectural decision is settled; raise only concrete unsupported capabilities or unresolved system-specific authorization choices.

## Project adaptation

Preserve issuer+subject-bound encrypted BookStack API credentials, content permissions, scope checks, correlation and no admin fallback. Add explicitly registered machine principal bindings to suitably scoped native BookStack accounts; browser personal-token setup remains for people, not mandatory per agent. The installed API cannot prove token owner via /api/system: never claim it does or grant user administration to compensate. Preserve SQLite/keyring recovery and write-conflict/unknown-outcome limitations. Human ChatGPT entry is ultimately LiteLLM; retain the current direct plugin until separately migrated. Read README.md and docs/production-checklist.md. Stable display name: BookStack – Production.
