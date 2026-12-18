# BookStack machine access

The personal plugin and the web login use Keycloak. The shared personal client
`litellm-internal-mcp` requires `openid bookstack:read`, an exact resource
audience and `litellm-read` on `bookstack-mcp-api`. Writing also requires
`bookstack:write` and `litellm-write`. No client-credentials grant is assumed.
Personal tokens never authenticate on the machine route.

## One-time installation

Set `machinePolicyFile` to a separate absolute private JSON file (0400/0600).
Keep `machineGrantsFile` during migration. The service checks the policy on
startup and on each request. Removing the policy after adoption disables
machine login. Back up the database, keyring, policy and original grants together.
Do not restore an older verifier with live grants after revocations.

Example with fictitious identifiers (replace the public verification key and
the SHA-256 fingerprint before use)

```json
{
  "admins": ["verified-keycloak-subject"],
  "gateway": {
    "issuer": "https://gateway.example.org",
    "publicKey": "Ed25519 verification key in SPKI PEM format",
    "serverId": "9c208ce8-c66c-46bc-a409-e9bb097c610f"
  },
  "reader": [{ "book": 1 }],
  "writers": [{ "area": "operations", "scope": [{ "book": 2, "chapter": 3 }] }],
  "agents": [
    {
      "subject": "worker",
      "userId": "pc-td-68361701-eca0-4a4b-8ec7-bb67b204b396",
      "initialPin": "SHA-256 fingerprint from LiteLLM",
      "areas": ["operations"],
      "expiresAt": "2027-12-31T23:00:00Z"
    }
  ]
}
```

The trusted inventory maps one LiteLLM user to one machine subject. Register new
identities here during onboarding. A flexible worker (`flexible: true`) can be
assigned explicit read and named write scopes by a manager within native rights.
A fixed worker uses the listed areas as ceilings. A manager requires
`manager: true`, `shared: false` and a verified signed gateway identity.
Managers cannot target managers or legacy subjects or edit human administrators.
The initial administrator list is protected. Only interactive web administrators
can select more registered humans under **Administratorer via Keycloak**.
Names are display labels. Authorization uses the verified issuer and subject.
Two clients using the same personal identity have the same rights and audit actor.

Keep each earlier subject with `legacy: true`, its exact expiry and the first
area matching approved existing writes. The original grant file and encrypted
credential stay in place. Set `gatewayOnly: true` where the previous bearer was shared. This rejects
direct presentation of that key while retaining its expiry, grant ceiling and
native credential for the individually verified gateway principal.
Original bearer keys never authorize management.
Rotation to a signed-only binding retires the legacy key. Revocation takes
precedence over both paths. A pre-policy installation retains native-only
scope enforcement for old keys until migration.

## LiteLLM integration

Use the existing HTTPS BookStack registration with personal OAuth authorization
code on `/mcp`. Every machine uses an individually scoped virtual key. Machine
egress goes to `/mcp/machine` on the same service. The gateway selects this
endpoint for a verified machine key associated with the registered BookStack
machine identity.

In LiteLLM 1.103.2, run `python3 gateway/patch.py SOURCE SETTINGS CANDIDATE`
against the unpatched version of the installed mcp_server_manager.py. Review the
diff, test the candidate in the gateway image, and back up the current deployment
before replacing the mounted gateway module. SETTINGS contains issuer, audience
(the full machine endpoint), server_id (the existing BookStack registration),
and signing_file (the private Ed25519 key inside LiteLLM). Pin the matching
public key and the same server ID in machine policy. Keep the private signing key
on the gateway and recheck the integration after gateway upgrades.

The machine key uses metadata purpose `bookstack-machine`, route `/mcp`, and
explicit tool permissions limited to connection status, search, browse or read
on that single registration. Use a key with an expiry. The gateway checks current
key ownership, expiry, block state and exact grants before signing a 30-second
assertion. The MCP checks issuer, audience, server ID, machine subject and
fingerprint and enforces the assigned BookStack profile. Keep assertions out
of model context and logs. This combined gateway integration covers readers.
The agent uses its own LiteLLM key and the BookStack alias.
A registered worker awaiting its first binding can discover tools and retrieve
pending status. Requests for documents fail before accessing native credentials.
A direct PaperClip connection using a server-wide credential does not satisfy
the per-agent requirement.

## Key register

Sign in at /setup/machines with an authorized personal Keycloak account. Open
**Nøkkelregister** and choose the existing empty reader profile `agent-leser`
or create a new profile. All profiles start with zero assignments. Existing
dedicated credentials, including managers, stay in their original namespace.
They cannot be selected for automatic migration.

1. Choose **Registrer ny nøkkel**. Enter a friendly name, choose read only
   or read and write, and supply the existing BookStack token. Both account
   name and numeric user ID are optional. Supplied values are checked against
   other registered profiles. Leaving a field blank during rotation preserves
   its previous value. Verify owner and privileges in BookStack. The API checks
   version and token validity only. Registration assigns no workers.
2. Grant Access System API on a dedicated account. Readers may share a key.
   Each writer requires a unique native account. Limit content rights to the
   approved area. Exclude global Viewer, moving, deleting, administration and
   permission changes. MCP writing only creates or updates pages.
3. Optionally enter book or chapter IDs such as 12 or 20/45. Leaving this
   field blank requires explicit administrator approval to follow the native
   account's current and future permissions for the selected mode. Clearing
   filters later restores this approved access. Without native approval, empty
   targets deny access and explicit filters must stay within the approved range.
   Enter the optional expiry date manually. New requests stop at 00:00 Europe/Oslo
   on that date. BookStack may reject a token earlier.
4. Review the machine checkboxes under each key or open **Maskinbrukere** and
   select keys under one worker. Review the proposed additions and removals and
   confirm. Both views update the same membership records. A writer key remains
   locked to the first worker even when unassigned. Rotation and removal
   require a preview. Revoke obsolete tokens separately in BookStack.
5. Each worker uses its own LiteLLM identity. Check bookstack_connection_status
   for available profile IDs. If multiple keys match an operation, supply the
   profile ID as `profile` to search, browse, read, create or update. The
   server selects exactly one assigned profile before making any native call.
   There is no retry with a different token. BookStack records the dedicated
   writer account. MCP logs the verified worker, selected profile, action,
   document and result.

### Register API and MCP

Use POST /api/machines or bookstack_machine_manage. List or filter by profile
using bookstack_machine_list. A verified manager may create profiles, edit
targets within approved bounds and manage worker assignments. The examples
use fictitious subjects and revisions. Refresh the list before each change.

- `{"action":"profile","profile":"agent-writer-one","mode":"writer","label":"Writer One","revision":0,"targets":[{"book":20,"chapter":45}]}` creates a profile. Use mode reader for a shared key. Updates use the current revision. Mode and approved ceiling cannot be changed here.
- `{"action":"key_preview","intent":"assign","profile":"agent-leser","revision":3,"members":["worker-one","worker-two"]}` previews replacement of the entire selection. Check added, removed, affected and final members. An empty array unassigns everyone.
- `machine_keys_preview` accepts subject, revision and registryRevision from the listed worker and keys containing the entire desired set of profile IDs. An empty array clears all registry assignments for that worker. The confirmation saves all changes in one transaction.
- `key_apply` takes only the confirmation reference from preview. It expires after ten minutes, belongs to the initiating actor, and commits once against the same revision. Stale changes fail atomically.
- Human administrators use key_preview with intent register, rotate or remove and no members. Removal uses key_apply. Registration and rotation use the protected form or personal HTTPS API only. POST action key_save with confirmation, optional account and optional numeric accountId, ceiling, dedicated set to true and credential containing tokenId and tokenSecret. For a new key, replace confirmation with create containing label and mode. Supply optional expiresOn as YYYY-MM-DD. A human administrator may set nativeRead for a reader or nativeWrite for a writer with an empty ceiling. The profile action accepts expiresOn for human administrators, with null to remove this local cutoff. Never send credential values through MCP, logs, chat or shell arguments.

## Dedicated accounts and earlier bindings

1. Create an isolated native account with Access System API and only its required
   content rights. Avoid a global Viewer or Admin role. The installed v26.09.2
   [API routes](https://github.com/BookStackApp/BookStack/blob/v26.09.2/routes/api.php)
   support users, roles and content permissions. Token creation is a
   [web operation](https://github.com/BookStackApp/BookStack/blob/v26.09.2/routes/web.php).
   Create a token in BookStack, verify its owner, rights and expiry manually.
   The system endpoint verifies API access and version only.
2. Sign in at /setup and open **Administrer maskintilganger**. Select the
   matching dedicated worker. Use the protected vault form if available.
   Alternatively configure a private per-agent nativeFile with tokenId and
   tokenSecret. These values never belong in tool arguments or policy.
3. List and bind the worker. This validates the staged credential again and
   places an encrypted copy in the separate machine namespace. Binding defaults
   to reader. Adding a staged credential alone does not activate it.
4. Set the common reader scope, then assign write roles as needed. Verify actual
   access with the intended agent. Scope metadata is the MCP ceiling. Native
   visibility and write permissions still apply to every BookStack request.
5. For rotation, deliver the new LiteLLM key to the agent through existing
   gateway key management. Switch the MCP pin using the new key hash, verify
   an actual call, then retire the previous LiteLLM key. For a native replacement,
   stage a new token and refresh before retiring the old token in BookStack.
   MCP revocation stops new requests here, including unexpired assertions.
   It does not delete keys in the other systems or cancel in-flight writes.

## Management interface

POST /api/machines accepts a personal resource bearer token and a JSON command.
The MCP tools are bookstack_machine_list and bookstack_machine_manage.
The console, API and tools use the same management function. A mutation needs
the current revision. After a conflict or uncertain outcome, list before retrying.
Results omit keys and fingerprints.

| Action  | Inputs in addition to action                                                                           |
| ------- | ------------------------------------------------------------------------------------------------------ |
| list    | optional subject                                                                                       |
| profile | profile, revision, optional label, targets and enabled within approved ceiling                         |
| reader  | dedicated accounts only, shared revision as revision, targets replacing the common read list           |
| bind    | subject, revision, keyHash if no initial pin or after revocation                                       |
| assign  | subject, revision, optional area and targets, optional extra read list named read for flexible workers |
| rotate  | subject, revision, keyHash from the newly delivered LiteLLM key                                        |
| refresh | subject, revision                                                                                      |
| revoke  | subject, revision                                                                                      |

A scope specifies book and optionally chapter, or page for read only.
Omitting area removes writing. An empty common read list permits no common
content. Book and chapter labels do not grant access. Listing and search
filter each upstream page, so an empty result can precede later matches.
Machine responses omit global totals, nested previews, rendered includes and
unrelated relations. Shelf access, container mutation, moving pages, deletion
and BookStack administration are unavailable to workers. Native page updates
lack atomic conditional writes. Reconcile an unknown outcome before retrying.
