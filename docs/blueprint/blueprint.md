# DeepReview AI

**Product and engineering blueprint · 17 December 2026 · Proposal v1.0**

A local code reviewer, an optional record of agent actions and a shared workspace for deciding what to ship. [Open the design packet index](README.md).

## 02 · A review before the commit

DeepReview helps a developer decide whether to keep an AI-assisted change. It explains the risk, shows what the agent actually reported, and checks a proposed repair before the user applies it.

> **The first customer**\
> A solo developer or small team using VS Code and Claude Code to ship a TypeScript web app. They can describe the feature they want, but may need help spotting a broken permission check or an unintended data disclosure.

### Three questions on the first screen

| Question | Evidence shown | Decision |
| --- | --- | --- |
| What changed? | A frozen diff, changed behavior, impacted callers and tests. | Keep the change, inspect a finding or narrow the scope. |
| What did the agent do? | Tools, document categories, commands, access requests and outcomes, with gaps marked. | Inspect a claim or correct the agent’s next task. |
| Will the fix work? | A small patch, results before and after, remaining risk and an undo path. | Approve the exact edit, request changes or leave it alone. |

### Product boundary

Start with a local review command that works without an agent, an account or a model. Add an opt-in recorder and a searchable library. Reuse the review interface for a read-only GitHub website after the local workflow earns trust. Defer a Chrome extension until a browser-only task justifies it.

### Repository reality

At [f20fbe4](https://github.com/Ishank2301/DeepReview-AI/tree/f20fbe4), the README describes URL and sentiment analysis. The tracked Python file is a short input exercise. There is no matching application scaffold. Preserve both until the owner approves replacing the old direction. All features, timelines and metrics here are proposals.

> **Reading guide**\
> Pages 3–9 cover the user experience and market. Pages 10–19 specify the system. Pages 20–23 cover quality, delivery, economics and the first build decisions. The companion prototype uses synthetic data.

## 03 · One change, two different stories

A developer asks an agent to add a public profile card. The agent reports success. The new response also includes an internal support note. What should the developer believe?

### Illustrative session  /  Juniper storefront  /  S17

| Record | Evidence | What the UI can say |
| --- | --- | --- |
| E01–02 | Read starts and completes for docs/profile.md. | The agent reported reading product documentation. Understanding is unknown. |
| E03–04 | Edit completes on src/profile.ts. The local diff also includes an unrelated CSS edit. | The agent reported a profile edit. No evidence assigns the CSS edit to it. |
| E05–07 | A test command is proposed. A permission request has no call ID. Separate telemetry reports user_reject for the test call. | One prompt request, one reported rejection. No matching execution result. Keep the request unlinked. |
| E08–09 | A later test call reports completion, with no structured exit code. | A tool completed. The test suite outcome remains unknown. |
| E10 / F01 | Snapshot A includes internalNote in publicProfile at line 18. A trusted contract allows only id and name. | High impact. The response exceeds its allowed fields. The rule cites evidence from code and policy. |

### The repair

Show a one-line replacement that returns only id and name. With separate permission, run an independent contract check in an isolated fixture. It fails on A and passes on candidate B. A positive test still returns both public fields. Repeat the static scan and compare all required checks.

> **Decision for the user**\
> “The public card could show a staff note. The proposed change keeps the name and ID. Four checks passed on this copy. Apply to your editor?” If the file changed, cancel approval and review again. The example is simulated.

## 04 · What already exists

Several tools already combine activity history with code review. Test whether connecting each important finding to the exact change and a checked repair improves decisions.

### Closest alternatives  /  primary sources checked 17 December 2026

| Reference | Documented capability | Design implication |
| --- | --- | --- |
| [Entire CLI and Trails](https://github.com/entireio/cli) | Commits link to agent sessions. Trails show findings and agent events as a branch evolves. | Keep a useful review before the first push. Show the exact data a user would share. |
| [agrev](https://github.com/aezell/agrev) | Combines a diff, conversation traces and static analysis. Supports per-file decisions and patch export. | Distinguish accepting a review suggestion from writing a file. |
| [agent-strace](https://siddhant-k-code.github.io/agent-trace/review/) | Evaluates session evidence such as rationale, validation and gaps for a branch. | Give coverage of activity a separate indicator from the result of code checks. |
| [Git AI](https://github.com/git-ai-project/git-ai) and [Agent Trace RFC](https://agent-trace.dev/) | Git AI uses Git Notes for line attribution. The RFC specifies portable contribution records. | Allow versioned imports later. Mark stale line mappings after edits. Attribution cannot prove a test ran. |
| [AgentTrace viewer](https://github.com/yoloizaac/agenttrace) | Turns an exported session into a local timeline in the browser. | Offer an offline, minimized report. Avoid retaining raw transcripts. |
| [Aura](https://github.com/Naridon-Inc/aura) | Describes signed, symbol-level change history with intent. | Group findings by the affected function. Record the source of each intent claim. |

### Research worth testing

The [TRACER preprint](https://arxiv.org/abs/2610.34098) proposes comparing recorded assumptions with changed functions and retaining checks after repair. Run an ablation on the same changes with and without session evidence. Measure false alarms as well as issue detection.

> **Evidence boundary**\
> This is a targeted review of published docs, project descriptions and research. Features were not independently benchmarked. No claim of exhaustive coverage, competitor weakness or technical exclusivity is justified.

## 05 · What to borrow and what to test

Keep the developer in the editor for the first decision. Use the website when a second person needs to understand a change or look back at previous reviews.

| Reference | Documented pattern | DeepReview product decision |
| --- | --- | --- |
| [CodeRabbit IDE](https://www.coderabbit.ai/ide) | Reviews staged and unstaged changes before opening a pull request. | Let the user choose the exact snapshot and inspect what was excluded. |
| [GitHub Copilot](https://docs.github.com/en/copilot/responsible-use/agents) | PR suggestions and cloud agent work with automated security scans. | Show the source and revision of checks. Keep agent self-reports separate. |
| [Cursor Bugbot Autofix](https://cursor.com/blog/bugbot-autofix) | Launches cloud agents in separate VMs for fixes and tests. | Preview the repair and its independent validation before applying it. |
| [Codex Security](https://openai.com/index/codex-security-now-in-research-preview/) | Uses application context, prioritization, validation and suggested repairs. | Ask which interfaces are public and what data must stay private. |
| [Lovable Security](https://docs.lovable.dev/features/security) | Presents findings and remediation in a builder’s publishing workflow. | Explain the impact in everyday language and suggest one next action. |
| [PR-Agent](https://github.com/The-PR-Agent/pr-agent) | Open-source PR review with multiple deployment paths. | Share a versioned review result between the CLI, extension and PR worker. |
| [Snyk AI](https://docs.snyk.io/snyk-data-and-governance/how-snyk-incorporates-generative-ai-into-the-platform) | Documents how generative features use code context. | Preview the exact snippets that may leave a device. Keep local review usable without them. |

### Competitive test

Give 8–12 target users two matched changes in counterbalanced order. One has a diff and review notes. The other adds linked actions, unknowns and patch checks. Swap which change gets the extra context across participants. Include a denied request, a manual edit and a failing check.

> **Decision rule**\
> Pursue activity capture if participants make fewer incorrect decisions without accepting more failed patches. If they mainly want precise reviews, improve findings first and leave the recorder optional.

## 06 · Where the product should live

A website can review a pull request. To describe activity inside a local coding session, DeepReview needs a cooperating agent or a trusted local integration.

| Surface | Available evidence | Cost and boundary | Sequence |
| --- | --- | --- | --- |
| VS Code desktop | Selected Git changes, file locations, editor versions and user actions. | One install. Restrict access to an approved local workspace. | First interface |
| Local helper | Events from an opted-in agent, normalized locally. Runs review jobs. | Bundling, signing and compatibility testing. No privileged OS monitor. | First engine |
| Web application | Uploaded review receipts and authorized PRs. No automatic desktop visibility. | Identity, isolation, retention and hosting costs. | Team pilot |
| GitHub App | Repository snapshots, PR events and check status with relevant grants. | Install per selected repo. No local command or prompt history. | After local beta |
| Browser extension | User-authorized page context or a link to the relevant review. | A [native host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) adds installation and permission burden for local access. | Defer |

### Initial compatibility contract

Propose VS Code desktop on Windows 11, a local Git workspace, TypeScript and JavaScript with npm lockfiles, and the interactive Claude Code CLI launched through DeepReview. Qualify a specific CLI and editor version pair in CI before release. No WSL, remote SSH, browser IDE or multi-root write support in the first release.

### Why this order

A standalone diff review provides value with recording turned off. A helper launched by the extension can add first-party hooks without scraping terminals. A website is worthwhile after there is something safe to share. Browser integration later can deep-link a GitHub PR to its review using opt-in site access.

> **Installation fallback**\
> No compatible agent means review only. No local Git baseline means an explicit snapshot review with unknown newness. In [Restricted Mode](https://code.visualstudio.com/api/extension-guides/workspace-trust), show only the sample and help. Never launch the helper there.

## 07 · The VS Code extension

The first useful action is Review changes. Offer recording as a separate choice and explain the collection boundary before the user starts an agent.

| Surface | What the user sees | Primary action and edge state |
| --- | --- | --- |
| Welcome | A sample review, local scope, excluded files and an optional activity switch. Show a sample stored event. | Review changes. Offer Start tracked session after trust and consent. |
| Status bar | Recording, paused, partial or off. Counts link to the last event and capture health. | Pause immediately. A dropped connection leaves a visible gap. |
| Review sidebar | Base and target, changed files, grouped findings, check status and a compact next step. | Open the highest-impact finding. Empty state distinguishes no changes from no supported files. |
| Editor diff | Relevant lines with a short consequence, evidence and a link to the affected function. | See proposed fix. On version mismatch, refresh the snapshot. |
| Activity drawer | Session, subagent, tool category, request and outcome. Expand to source, time and correlation method. | Filter by permissions or failed actions. Unknown stays visible. |
| Patch panel | Before and after, exact file list, test plan, validation result and unverified scope. | Validate copy, then Apply to editor. Never save, stage or commit by default. |

### Interaction rules

Use native commands, diagnostics and diff editors first. Clear diagnostics when their revision expires. A [webview](https://code.visualstudio.com/api/extension-guides/webview) may display richer evidence using local resources, a restrictive content policy and validated messages. Never accept a path or shell command directly from that view.

> **Accessibility**\
> Every severity and status has a text label. Keyboard users can open a finding, inspect evidence, return to their previous line and cancel the patch. Announce completion once. Avoid live announcements for every event.

## 08 · The website and review library

Build a read-only review workspace for teams. A shared session contains only fields the author explicitly released. The website has no access to a developer’s running terminal.

| Route | Layout | Required behavior |
| --- | --- | --- |
| /start | Select a workspace and repository. Show permissions, retention and an example public summary. | Try a sample before connecting. Handle revoked access without retry loops. |
| /reviews | Left navigation, repository switcher, PR title, exact head, unresolved findings, coverage and freshness. | Prioritize new severe findings, then inconclusive checks. Group duplicate runs. |
| /reviews/:id | File list, central diff and right evidence panel. A compact header shows baseline, head and check results. | Open linked event, inspect check or return to editor. Mark obsolete heads prominently. |
| /sessions/:id | Chronological lanes for tools, requests, files and validation. Summary sentences link to evidence. | Collapse repeats while preserving count and order. A missing trace explains how to opt in. |
| /library | Search field, filter chips, results and a preview. List date, repository, capture coverage and resolution. | Save a view, export a redacted report or request deletion. Empty searches offer clear filters. |
| /settings | Repository grants, members, processing consent, retention, exports and deletion receipts. | Show effective policy and revoke access. Reject direct links after revocation. |

### Example search

Search for “profile” with repository Juniper, last 7 days, event permission, decision rejected and issue privacy. Match authorized sessions with that decision and linked finding. Open E07 within S17, then F01. An unrelated rejected request elsewhere must not qualify.

> **Navigation contract**\
> On a small screen, replace columns with Summary, Diff and Evidence tabs. Preserve filters and scroll when returning. A link to the extension carries an opaque review ID. The extension confirms repo and revision locally before opening it.

## 09 · Guidance for fast-moving builders

Help someone who asked for a feature decide what to do next. Each suggestion should be understandable without a security background and inspectable by an experienced reviewer.

### The finding card

| Layer | Illustrative copy for F01 |
| --- | --- |
| Headline | A public profile could include a private support note. |
| Why it matters | Someone viewing the public card could receive text meant for staff, even if the page hides that text. |
| Show evidence | The public response includes internalNote in src/profile.ts at line 18. Contract P01 permits id and name. Inspect the code or open the check. |
| Smallest change | Return only the two fields the card needs. Check that a normal card still loads and that extra fields stay private. |
| Remaining doubt | The check covers this response builder. Other endpoints and stored data have not been reviewed. |

### Guided coding workflow

**Before a change.** Ask the user to confirm intended behavior, sensitive boundaries and allowed files. Save an optional short, sanitized scope statement. Edits outside the stated scope are review questions, never automatic accusations.

**During a change.** Group normal activity silently. Surface only a relevant boundary crossing, missing evidence or a new severe finding. A recorded permission request opens the provider’s controls. DeepReview cannot grant the provider permission.

**After a change.** Offer an editable handoff. Show the exact text and let the developer copy it. On the next diff, re-run the same check and reopen unresolved findings. Do not send instructions to another agent automatically.

> **Suggested handoff**\
> “Change only publicProfile in src/profile.ts to return id and name. Keep existing callers working. Show a focused check for both allowed fields and the absence of extra fields. Explain anything you could not verify.”

### Keep the user in control

Offer Explain, Preview fix, Dismiss with reason, and Review later. Record scoped, expiring dismissals by rule and symbol. Reopen on policy or relevant behavior changes. A dismissal never converts a failed test into a pass.

## 10 · System architecture

Use one TypeScript review core and two thin interfaces. Separate the recorder, the untrusted analysis environment and the component allowed to edit a buffer.

~~~mermaid
flowchart TB
  subgraph Device["Developer device"]
    A["Agent hooks + optional decision logs"] --> B["In-memory privacy filter"]
    B --> C["Local event library"]
    D["Selected Git diff + buffers"] --> E["Read-only checks"]
    C --> F["Review + evidence"]
    E --> F
    F --> G["Patch preview"]
    G -->|Consent to run| H["Isolated validation"]
    H -->|Checks pass + exact approval| I["Conditional editor edit"]
    I --> J["Recheck or guarded undo"]
  end
  subgraph Service["Optional team service"]
    K["Authenticated API"] --> L["Scoped team library"]
    L --> M["Web review"]
    N["Selected GitHub repositories"] --> O["Isolated PR review"]
    O --> M
  end
  F -. "Preview + opt-in export" .-> K
~~~

### Boundaries and responsibilities

**Local control.** The extension owns consent and editor versions. A signed helper outside the checkout owns a per-user named pipe, capture health, the review queue and encrypted local storage. Prefer a packaged runtime over a workspace executable. Pass opaque snapshot handles through a narrow protocol.

**Read-only analysis.** Stream raw hooks into an allowlist filter in memory. Send normalized facts to the event store. Independently send selected source bytes to restricted workers. Parsers, scanners and the optional model receive no editor capabilities. Only the extension can apply reviewed edits.

**Optional network.** Team features use a Next.js frontend, authenticated API, PostgreSQL, transactional job queue and ephemeral workers. Sync and external model processing are independent, off-by-default decisions. A local review must work if the service disappears.

> **Defer complexity**\
> One local executable with isolated child workers is enough for the pilot. Avoid a global daemon, Kafka, a vector database and fleet monitoring. Add distributed workers only when queue delay or tenant isolation warrants them.

## 11 · Review the exact change

Review code first. The same selected bytes must receive the same deterministic checks whether a human, an agent or both produced them.

### 01  /  Freeze and inventory

Select HEAD to index, index to working tree, HEAD to current editor buffers, or merge base to PR head. Include explicit untracked files only. Record file modes, buffer versions, exclusions and relevant imports. Hash a canonical manifest including paths and content digests. Pin policy, analyzer versions and advisory database separately.

### 02  /  Run independent checks on base and target

| Category | Local analysis plan | When evidence is weak |
| --- | --- | --- |
| Correctness | Use the [TypeScript compiler](https://www.typescriptlang.org/docs/handbook/compiler-options.html) with a bounded virtual file set. Check signatures, changed returns and impacted callers. | List missing declarations. A partial graph cannot certify type safety. |
| Security | Use a trusted parser and original [ESLint rules](https://eslint.org/docs/latest/integrate/nodejs-api) for explicit public response contracts, sensitive logging and required guards. | A pattern without a proven path is a review question. Publish each rule’s limits. |
| Secrets | Scan selected content using a pinned [Gitleaks](https://github.com/gitleaks/gitleaks) build and trusted rules. Retain a type, location and keyed fingerprint only. | Mask before any rendering or model use. Advise revocation if exposed. Deleting a line cannot rotate a credential. |
| Dependencies | Compare npm lockfile changes with a preloaded [OSV database](https://google.github.io/osv-scanner/usage/offline-mode/) in full offline mode. | Show version and age. No database means unscanned. An advisory match alone cannot prove reachability. |
| Tests and behavior | Map changed functions to existing tests and specified invariants. Compare approved baseline checks against the candidate. | Missing test evidence is a gap. Test presence alone says nothing about its result. |

> **Scanner isolation**\
> Use ESLint overrideConfigFile=true and allowInlineConfig=false. Disable repo plugins, build scripts, network resolution and external Git helpers. Source configuration is untrusted input. Load policy from a separately trusted version.

## 12 · Make every finding defensible

Distinguish observed code behavior from an interpretation. Reserve high-priority interruptions for material impact supported by checkable evidence.

### 03  /  Normalize and challenge

Compare base and target under the same policy. Classify as introduced, existing, resolved or baseline unknown. Deduplicate by repository, rule family, symbol and normalized location. Use a stable fingerprint across moved lines only when the symbol still matches. Preserve the original evidence.

### 04  /  Rank impact separately from confidence

| Field | Example finding F01  /  proposed contract |
| --- | --- |
| Identity | F01 · privacy.public-fields · introduced · snapshot A · src/profile.ts, line 18 · publicProfile |
| Impact | High if this public response reaches customers. It includes a staff-only field. Confirm the endpoint’s audience. |
| Evidence | Local comparison E10 shows the changed response. Owner policy P01 lists two allowed fields. Agent edit E04 provides context only. |
| Confidence | High for the extra property against an explicit contract. Actual disclosure to a real customer is unconfirmed. |
| Remedy | Project to id and name. Preserve both values. Add a negative property check and a positive behavior check. |
| Status | Open until independent checks on the new snapshot pass. The current suite’s coverage of other routes is unknown. |

### 05  /  Optional reasoning

Give a model only the redacted, selected diff, a bounded slice of callers, policy identifiers and check summaries. Ask for structured claims with location, evidence IDs, counterevidence and a proposed next check. Reject nonexistent ranges, missing references and oversized output. No tool access.

Model-only observations remain suggestions. A deterministic check or human review must substantiate them before escalation. Sort by impact, corroboration and newness. Show at most three priority cards initially, preserving the complete list.

> **Inconclusive result**\
> A timeout, missing baseline, unsupported file or unavailable model appears in coverage. “No findings from the completed checks” is accurate. “Secure” exceeds the evidence.

## 13 · Repair with explicit approval

A patch is a proposal bound to a version. Validation runs on disposable copies. The user decides whether a checked change may reach the editor.

### Smallest useful repair  /  illustrative one-line diff

~~~diff
- return { id: p.id, name: p.name, internalNote: p.internalNote }
+ return { id: p.id, name: p.name }
~~~

| Step | Required operation | Stop condition |
| --- | --- | --- |
| 1 · Propose | Build a deterministic template or constrained suggestion. Show every changed line, intended impact and rollback plan. | Block hidden changes, binary files, links, renames, extra paths, policy or test weakening. |
| 2 · Validate | Run the same independent checks on A and B. Test in an isolated copy only after specific consent. Record tool and environment digests. | No isolation, timeout or missing dependencies means unverified. Failed or flaky required checks block Apply. |
| 3 · Approve | Show A and B, patch digest, check results and exclusions. Require a deliberate, short-lived, single-use approval. | A changed input, expired consent or stale version invalidates both approval and the candidate. |
| 4 · Apply | Recheck whole manifest and document version. Use one [text-only editor edit](https://code.visualstudio.com/api/references/vscode-api#workspace.applyEdit) on a clean, existing file. Verify resulting bytes. | If a safe version check is unavailable, offer preview/export only. Never force overwrite, save or stage. |
| 5 · Recheck | Re-scan the editor result. After save, bind final status to the saved hash. Keep the inverse in memory while the session is open. | Any new edit expires the result. Offer guarded undo only when the post-image still matches. |

### Validation receipt for B

In the example, the field contract fails on A and passes on B. Both versions preserve public values and type-check. A final independent scan checks for new high-impact findings. Record each outcome, duration and scope. Tests written by the proposing agent alone cannot establish success.

> **Recovery**\
> If a post-check fails, keep the failure visible and offer Undo after another version check. If the document has changed, show a three-way comparison and leave resolution to the user. Never reset the entire working tree.

## 14 · Capture only supported activity

Launch a tracked interactive CLI session from a trusted folder. Use per-run [Claude settings](https://code.claude.com/docs/en/cli-reference) outside the repo. Keep the existing policy intact. The observer issues no permission decisions and never modifies tool inputs.

### Claude Code mapping  /  confirm against pinned releases

| [Hook or signal](https://code.claude.com/docs/en/hooks) | Keep after minimization | Evidence limit |
| --- | --- | --- |
| SessionStart, SubagentStart / Stop, SessionEnd | Launch ID, provider session alias, parent / actor aliases and times. | Missing end means interrupted or unknown. A turn stop need not end the session. |
| InstructionsLoaded, Read | Instruction scope or file category, safe path alias and outcome. | A successful read is provider-reported. It cannot demonstrate understanding. |
| PreToolUse | Tool family, call ID, target class, command category and mode. | Intent only. It does not prove a process started. |
| PermissionRequest | Record request independently. Keep tool and coarse target. No raw arguments. | No tool_use_id here. A request cannot prove a dialog was seen or accepted. |
| [OTel tool_decision](https://code.claude.com/docs/en/monitoring-usage#tool-decision-event), PermissionDenied | Record keyed accept, reject or dismissal and source. PermissionDenied covers auto-mode denials. | Some rules emit no decision. Config can mean several things. Hooks alone cannot establish every approval. |
| PostToolUse, PostToolUseFailure | Outcome, duration, interruption, structured exit status when present. Normalize Bash and PowerShell. | A background launch may still be running. Never infer exit status from free text. |

### Optional decision enrichment

Use an authenticated, launch-scoped loopback receiver only after consent and a supported configuration check. Disable content and identity fields where possible and drop everything outside the allowlist at ingress. Preserve an existing managed exporter. If isolation or compatibility fails, use hooks alone.

> **Human decisions**\
> For the interactive CLI, distinguish user_temporary, user_permanent, user_reject and user_abort. A temporary grant may cover a session. A dismissal is different from a rejection. A hook or config choice is never attributed to a person.

## 15 · Evidence and searchable memory

Use separate records for the agent’s report, what DeepReview measured, and what someone inferred. Preserve unknowns through summaries, exports and search.

| Quality | Examples | Permitted statement |
| --- | --- | --- |
| Observed | Local content hash, diff or validator exit status for an exact copy. | “Two files differ. Check V02 passed on B.” |
| Reported | Provider hook, keyed decision event, tool response or compatible trace import. | “The agent reported editing the profile function.” |
| Inferred | Path classification, proposed intent, unbound link to a session. | “Likely documentation. Identity of the editor is uncertain.” |
| Unavailable | Disabled hooks, dropped result, private subprocess tree or unsupported client. | “No result recorded.” Never turn silence into a successful action. |

### Correlate without guessing

Keep independent axes for permission (requested, accepted, rejected, dismissed, unknown) and execution (proposed, started, completed, failed, interrupted, unknown). Only record started on an explicit start signal. Join using workspace, adapter, launch, provider session, actor where available and tool call ID. Preserve unkeyed events independently.

Store arrival time, optional source time, producer sequence and random event ID. Reuse event IDs on retries. Never collapse two identical calls solely by content. Flag sequence gaps, collector restarts and late events. Recompute summaries after late data. Relate edits by matching content evidence or mark them unassigned.

### Keep the library useful

Classify docs, instructions, source, tests, dependency files, configuration, sensitive targets and unknowns in memory. Store safe aliases or keyed path fingerprints, never document bodies by default. Index a sanitized title, repository, date, actor, tool, outcome, issue type and status. Use [SQLite FTS5](https://www.sqlite.org/fts5.html) only for sanitized text.

> **Summary rule**\
> Generate a deterministic digest first. Each sentence carries event or check IDs. Reject unsupported model claims and fall back to the digest. If a cited event expires, remove or regenerate the dependent summary and its index.

## 16 · Storage and interface contracts

Keep raw code and patch bodies out of the history database. Use handles for temporary local artifacts and stable identifiers for the evidence a user can inspect.

| Record group | Minimum fields and relationships |
| --- | --- |
| Workspace / session | Owner, repo alias, consent version, launch, adapter version, capture state, start, end and expiry. A workspace scopes every key. |
| Event / evidence | Event ID, source and receipt times, actor, call, phase, target category, provenance, source sequence, safe result and gap flag. |
| Snapshot / review | Base and target digests, policy and analyzer versions, per-check coverage, status, exclusions and findings. Session link is optional. |
| Finding / patch | Rule, location, impact, confidence, evidence links, state, patch digest, precondition, expected result and expiry. Approval is single-use. |
| Validation / summary | Environment digest, check ID, result, duration and tested snapshot. Store sanitized summary sentences with evidence links. |

### Example local protocol  /  authenticated named pipe

~~~json
{"v":1,"op":"review.create","id":"r17","snapshot":"A","model":"off"}
{"id":"r17","status":"queued","review":"R17"}
{"v":1,"op":"patch.check","patch":"B","runGrant":"G7"}
{"v":1,"op":"patch.apply","patch":"B","expected":"A","approval":"K9"}
{"error":"STALE_SNAPSHOT","retry":"refresh_review"}
~~~

The extension owns patch.apply. A web client cannot call it. Example handles abbreviate random capabilities. Bind a grant to user, workspace, manifest, exact operation, expiry and nonce. Never log bearer values. Retry read-only requests by opaque ID. Reject reuse of a consumed edit grant.

### Cloud API  /  later

GET /v1/reviews/{id} returns an authorized result and ETag. GET /v1/sessions accepts a signed cursor and scoped filters. POST /v1/exports returns 202 and a job ID after preview. DELETE /v1/sessions/{id} returns a purge receipt. Use 404 for invisible resources, 409 for stale revisions, 422 for invalid shape and 429 with retry guidance.

> **Engineering handoff**\
> The companion package contains a closed JSON event schema, synthetic session records, a SQLite design and validation checks. The examples define a proposed contract. They do not collect real activity.

## 17 · Privacy and isolation by default

Recording is off until a user opts in for a workspace. Local scanning, activity capture, test execution, model disclosure, team sharing and applying changes each have their own control.

| Threat | Control | Required test |
| --- | --- | --- |
| Sensitive data in traces | Allowlist fields in memory before [logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html). Drop prompts, file bodies, environment, full paths, command arguments, stdout and stderr. No raw crash dumps. | Seed unique markers in each field. Check database, indexes, exports, logs and network. |
| Hostile repository or [prompt injection](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html) | Treat instructions, patches and tool text as data. No model tools. Enforce trusted policy and message schemas outside the model. | A comment cannot change scope, publish data, grant consent or suppress a rule. |
| Untrusted execution | Use a disposable VM with no host mounts, credentials, agent sockets or network. Copy only allowed inputs. Limit CPU, time, processes, RAM and output. | Reject traversal, symlinks, junctions and external config. No VM means static checks only. |
| History tampering | Hash-chain minimized events per session and seal the final digest using an OS-protected key. Mark incomplete or damaged histories. | Detect mutations, reordering and truncation of sealed sessions. Same-user compromise remains a limit. |
| Cross-tenant access | Bind verified identity and repo membership to each row, job, cache, export and search. Enforce [row policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) with a non-owner role. | Deny cross-tenant IDs and stale access, including deep links and job retries. |

### Proposed lifecycle

Default local metadata retention is 30 days, configurable to session-only, 7 or 30 days. Encrypt the database, journal and search index with a per-workspace key protected by the OS. Keep source in memory or isolated scratch during a job. Discard scratch on completion, timeout or restart recovery.

> **Delete everywhere under product control**\
> Hide a deleted session immediately. Purge linked data, indexes, keys and replicas within 24 hours. Propose 30 days for backup expiry with tombstones reapplied on restore. Disclose that files users already exported remain outside product control.

## 18 · GitHub and the team website

Begin with read-only review of selected repositories. A team reviewer needs the exact PR revision, current coverage and a way to inspect the evidence without seeing a developer’s private history.

### Installation and event lifecycle

**01  /  Limit grants.** Request [Pull requests read](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files) for metadata and file lists, [Contents read](https://docs.github.com/en/rest/repos/contents) when retrieving source and required metadata access. Offer [Checks write](https://docs.github.com/en/rest/checks/runs) separately for publishing results. No contents write, merge, administration or workflow grant.

**02  /  Authenticate.** Verify [the signature](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) on the original body, validate action and installation, then insert a durable job keyed by [delivery ID](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks). Acknowledge after enqueue. Retry failures with bounded backoff and reconcile missed events.

**03  /  Freeze.** Capture repository ID, merge base, head SHA, policy and ruleset. Paginate changed files. GitHub’s PR listing caps at 3,000 files. An incomplete comparison must remain partial. Cancel outdated jobs and recheck head and access before showing results.

**04  /  Isolate.** Fetch required blobs through a short-lived installation token outside the analyzer. Hand workers content only. Treat forks as untrusted. Do not run contributor code with base-repository secrets or a privileged [workflow](https://docs.github.com/en/actions/reference/security/secure-use).

**05  /  Publish.** Keep results advisory initially. On explicit enrollment, post one head-bound summary with deduplicated annotations. [Protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) can accept skipped or neutral checks. A required policy must fail explicitly if mandatory coverage is missing.

### Sharing and permissions

The author previews a sanitized packet, including withheld fields and the exact destination, before sharing. A repository reviewer sees scoped findings and released evidence. A maintainer can triage. An admin manages grants and retention without automatic access to private traces.

> **Revocation**\
> Recheck authorization on every request and before each queued job. On uninstall or access loss, stop ingestion, cancel work, invalidate caches and remove access immediately. Never reuse a local result on a different head.

## 19 · Build and operate a reliable product

Ship the review engine as a versioned component. Keep configuration controlled by the product or the authorized owner. A repository under review must never select its own security policy.

### Proposed repository layout

~~~text
apps/vscode       Commands, diagnostics, diff and editor approval
apps/desktop      Local helper, IPC, queue and encrypted database
packages/review   Snapshot, rule engine, evidence and patch planner
packages/events   Schemas, redaction, migrations and digest builder
adapters/claude   Launch settings, hooks and optional decision receiver
runners/isolated  Disposable environments and independent check receipts
fixtures/         Paired changes, trace replays and negative controls
apps/web + api    Later team portal, GitHub intake and job workers
~~~

### Failure handling

| Condition | Behavior | Recovery |
| --- | --- | --- |
| Queue full or disk locked | Drop raw input, show partial coverage. A passive hook must not block the agent indefinitely. | Retry sanitized events only. Record a gap when possible. |
| Analyzer crashes | Keep finished checks and mark missing ones. Cap retries and quarantine the tool version. | Offer local retry or rollback to the last signed build. |
| Model unavailable | Use deterministic explanations and rules. No silent model or region change. | Offer a retry with renewed disclosure if needed. |
| Unsafe test runner | Do not execute project scripts. An [npm configuration flag](https://docs.npmjs.com/cli/commands/npm-ci/) alone is insufficient isolation. | Show what is blocked and how to validate using a supported environment. |
| Provider schema drift | Reject unknown fields and types. Set the connector to degraded, leaving review available. | Update against recorded synthetic fixtures and canary builds. |

### Release engineering

Pin dependencies, generate an SBOM, sign artifacts, verify updates and keep a rollback build. Test migrations with an encrypted backup and restore drill. Log only coarse counters, rule versions and latency buckets. Provide a visible diagnostics preview and a security reporting channel.

> **License checkpoint**\
> Audit pinned scanners, parser dependencies, rules and data feeds separately. The [Semgrep Rules License](https://semgrep.dev/legal/rules-license/) limits redistribution and service use. Check [CodeQL CLI terms](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/scan-from-the-command-line/set-up-codeql-cli) before any use. Start with original rules and permitted components.

## 20 · Quality gates that can stop a release

These are proposed pilot thresholds. Nothing here is a measured score. Label every published result by supported language, rule version, sample size and unknowns.

### Build an independent evaluation set

Use at least 120 paired, team-authored TypeScript changes and clean controls across 12 small fixture repositories, with realistic documentation, manual edits and benign credential markers. Split by repository before tuning. Keep a locked evaluation set with at least 60 issues and 60 clean changes. Expand it if estimates are unstable.

Two reviewers label impact, location and expected remedy independently. Adjudicate disagreements blind to the tool. Match one finding per ground-truth issue by behavior and affected symbol. Track duplicates separately. Consult [ReviewBench](https://github.com/review-bench/ReviewBench) for methodology and [OWASP ASVS](https://asvs.owasp.org/) for applicable control categories.

| Measure | How to compute it | Proposed gate |
| --- | --- | --- |
| High-impact precision | Confirmed high findings divided by all high findings. Collect at least 50 predictions before claiming a rate. | At least 90%. Publish uncertainty. |
| Supported recall | Seeded issues found divided by seeded in-scope issues, including missed scans. | At least 80%. Report per class. |
| Clean change noise | Clean cases with a false high alert divided by all clean cases. | No more than 5%. |
| Patch safety | Race, wrong-version, rejected, replayed, interrupted and undo scenarios across 1,000 trials. | Zero unintended writes. Every failed required check blocks Apply. |
| Capture quality | Known supported events captured in replay and live fixtures. Separately document unsupported surfaces. | At least 99%. Zero invented approvals or authorship claims. |
| Privacy and scope | Marker retention, unapproved traffic, unsafe paths and tenant access tests. | Zero leaks or boundary failures in the suite. |
| Responsiveness | p95 on a disclosed 4-core, 16 GB reference machine. Warm 20-file, 500-line change, excluding optional model and tests. | Under 10 s to static result. Under 100 ms observer overhead per hook. |

> **Stop rule**\
> Block release on any unauthorized write or disclosure. Disable a rule with unreliable severity, show insufficient evidence for small samples and publish 95% confidence intervals for measured rates.

## 21 · A phased delivery plan

Planning estimate for two experienced full-time engineers, part-time product design and independent security review. Re-estimate after the first two weeks. A solo developer should preserve the sequence and reduce scope.

| Phase | Build and owner | Exit condition |
| --- | --- | --- |
| Weeks 1–2 · Proof | Engineer A freezes diffs and renders one finding. B validates hook and decision fixtures on Windows. Designer tests the sample. | One local review without credentials. Known missing events stay unknown. Prove a feasible isolation path. |
| Weeks 3–5 · Alpha | A builds trusted analysis, baseline comparison and coverage. B adds sanitized capture, SQLite and activity search. | Replay S17, retrieve its rejected call, open F01 and review with the collector off. No raw data retained. |
| Weeks 6–8 · Repairs | A adds template patches and independent contracts. B builds validation isolation, approval and guarded undo. | Show a failed check, stale file and working success path. Fail closed if isolation is unavailable. |
| Weeks 9–12 · Pilot | Both run evaluations, harden packaging, test recovery and observe opted-in design partners. | Pass safety gates, publish known limitations and decide whether users repeat the workflow. |
| Later · Teams | After pilot demand, budget another 6–10 weeks for identity, GitHub ingestion, shared library and access controls. | An independent tenant review and revocation drill pass before accepting private repos. |

### Reduce scope when needed

Ship a read-only preview if safe application or isolation remains unresolved. Keep a high-quality rule set for one stack. Defer repo-wide autonomous remediation, full transcript storage, browser scraping, additional languages and mandatory merge checks.

### Connector expansion

Trial [Codex hooks](https://developers.openai.com/codex/hooks) next. [App Server](https://developers.openai.com/codex/app-server) can carry approval exchanges when DeepReview is the client. Test [Copilot](https://docs.github.com/en/copilot/reference/hooks-reference) and [VS Code hooks](https://code.visualstudio.com/docs/agent-customization/hooks) per harness. Reconfirm [Cursor integration](https://cursor.com/docs/agent/hooks) against installed versions. An [MCP adapter](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) sees only instrumented connections.

> **Dependency rule**\
> Each new connector must document observed, reported and missing fields and pass the same denial, interruption, privacy and duplication tests before it earns a supported label.

## 22 · Prove that developers return

Free local review is the entry point. The paid hypothesis is that teams will pay for repeatable policy checks, collaborative evidence and less time reconstructing an AI-assisted change.

### Proposed packaging  /  test before charging

| Offer | Value | Validation signal |
| --- | --- | --- |
| Local · free | Diff checks, explanations, private session history, manual fixes and export. No account required. | A developer reviews a second real change in the next seven days. |
| Individual · optional | Metered, opt-in deeper reasoning and extra validation capacity. Test US$12 and US$20 monthly offers. | Willingness to pay after using the local workflow, with a clear cost cap. |
| Team · later | GitHub checks, shared receipts, centrally versioned policy, role controls and longer approved retention. | A team runs a repeat pilot across multiple repos and requests a paid plan. |

### Pilot scorecard

Recruit 8–12 developers across solo and small teams. Observe setup, first review, one correction and a return session over two weeks. Use voluntary interviews or opt-in aggregate counts. Never rank individual employees by recorded activity.

**Activation.** Target 8 of the first 10 participants completing a useful review within ten minutes. Track which installation step failed and whether users understood recording consent.

**Outcome.** Track reviewed changes with a user-confirmed decision and appropriate check evidence per active project per week. Count a reasoned rejection as useful. Independently audit accepted fixes for regressions. Target 6 of 10 returning within seven days.

**Trust.** Ask users to identify who approved a test, whether it ran and what the patch changed. Track incorrect answers and unwanted recording. Acceptance rate alone rewards unsafe defaults.

> **Unit economics example**\
> Hypothetical US$15 plan at a 70% gross margin leaves US$4.50 per user per month for variable costs. Reserve US$1.50 for other usage. At 30 assisted reviews, allow US$0.10 each. Meter tokens, retries, runner time, storage and egress. Stop at the budget or ask before additional spend.

## 23 · The first engineering sprint

Prove the hardest assumptions before building an account system. The demonstration should start with an ordinary local diff and finish with an informed decision.

| Ticket | Scope and dependency | Acceptance test |
| --- | --- | --- |
| DR-01 | Create clean and changed synthetic profile fixtures and a separately approved field contract. No dependency. | Baseline passes. Changed fixture fails. A nearby manual CSS change stays unassigned. |
| DR-02 | Build read-only snapshot and rule prototype for DR-01. Include dirty-buffer detection. | Same input and policy yield the same finding fingerprint. Missing base is labeled. |
| DR-03 | Build the schema adapter from the provided sample before connecting the CLI. Independent of DR-02. | Replayed retries do not double-count. Rejected, dismissed and unknown outcomes remain distinct. |
| DR-04 | Test a tracked local CLI launch against DR-03 and preserve existing settings. | No observer output changes agent policy. Disable enrichment and verify honest gaps. |
| DR-05 | Bind DR-02 results and DR-03 events to the sidebar, history and evidence links. | Open F01 from S17. Search for a rejected test request. Review successfully with tracking off. |
| DR-06 | Investigate isolated validation and conditional editor writes using DR-01 copies. | Concurrent edits, unavailable isolation and expired grants leave the working file untouched. |

### Founder decisions with recommended defaults

**Who comes first?** Start with solo developers and small TypeScript teams in VS Code. Validate actual agent usage before investing in adapter two.

**What can leave the laptop?** Default to nothing from a review. Add one-time snippet sharing only with preview, provider terms and clear retention. Keep recording optional.

**How much autonomy?** Require approval per exact edit. Keep PR feedback advisory during the pilot. No automatic pushes, merges, credential changes or dependency upgrades.

**When to build the website?** Prioritize it after at least three teams ask to share a review with another person. Validate willingness to pay before hosting sensitive code.

> **First demo to approve**\
> A developer spots an unexpected public field, sees that the agent’s test result is unknown, inspects a small repair, rejects a stale copy and accepts only the checked revision. That is the first end-to-end product milestone.
