# DeepReview AI

**[Live Demo](https://ishank-deepreview.vercel.app/) · [API health](https://ishank-deepreview.vercel.app/api/health)**

The hosted Node.js API parses a submitted snippet with TypeScript and uses the extension’s three correctness checks. SQLite supplies rule descriptions and fixes. Use only non-sensitive excerpts. The service does not run or save your code. Full workspace and staged-change review require VS Code.

After installing the root dependencies, use Node 24 to run `node web-check/prepare.mjs ../deepreview-release` and deploy the generated directory as a Vercel project. Always use an empty output directory so an older SQLite catalog cannot carry obsolete rules into the release. No environment variables are required. Test with a comparison to NaN and confirm that changing it to `Number.isNaN(value)` clears the finding.


**Local offline edition** · Explore a simulated review and replay the activity timeline with synthetic data. The browser walkthrough runs entirely on your device. To inspect your own code, install the TypeScript extension for VS Code below.

To run the walkthrough locally, open [walkthrough.html](docs/blueprint/walkthrough.html) in a browser. It uses plain HTML, CSS and JavaScript and requires no environment variables.

**0.5.0 · Local pilot preview for VS Code desktop**

Review JavaScript and TypeScript changes before committing. Inspect a finding, open its exact location, or draft a follow-up prompt. An optional Claude Code observer describes reported tool actions and permission requests. The static review works without recording, accounts, model access or an internet connection.

Run `npm run test:web` to type-check the HTTP handler and test the release catalog and parser. Each build recreates the catalog. The checker shows up to 50 findings in source order and flags truncated results.

## Next-stage engineering

[Engineering roadmap](ROADMAP.md)

1. **Hardening** — Guard the SQLite catalog and return the first 50 findings in source order.
2. **Delivery** — Test the web bundle and VSIX independently before promotion.
3. **Measurement** — Compare rule accuracy and parse latency against versioned fixtures.
4. **Expansion** — Compare two snippets and collect optional local feedback.

## Quick start from GitHub

Install Git, Node.js 24 with npm 11, and VS Code desktop 1.100 or later. If you use a Node version manager, the repository includes a `.nvmrc` file. Run these commands in a terminal.

~~~sh
git clone https://github.com/Ishank2301/DeepReview-AI.git
cd DeepReview-AI
npm ci --ignore-scripts --no-audit --no-fund
npm run package
~~~

The build creates `dist/deepreview-ai.vsix` and `dist/cli.cjs`. The extension package, compiled files and dependencies are generated locally. No API key, `.env` file, database, Docker installation or model is required for the sample or built-in checks.

## Try the extension

1. From the Extensions menu in VS Code desktop, choose **Install from VSIX…** and select the DeepReview package. This is a locally built, unsigned preview.
2. Open a single trusted local folder. Use the shield icon in the Activity Bar or run **DeepReview: Open Review Workspace** from the Command Palette.
3. Select **Explore a sample review**. Expand the public response finding and choose **Preview fix** to inspect a read-only diff. Choose **Validate in isolation** to compare the original and proposed mappings on four synthetic inputs. The sample also loads ten fictional events when the current timeline is empty.
4. Choose **Activity** and filter for `permission`. A request without a call ID stays unlinked. A completed shell tool alone cannot establish that the tests passed.

No other VS Code extensions are required. The preview targets VS Code 1.100 or later. Git must be available on PATH for repository comparisons. Tracked Claude sessions additionally need a standalone Node executable and a compatible interactive Claude CLI.

## Choose the source

| Action | Input and baseline |
| --- | --- |
| Review working changes | Tracked JS/TS disk changes and unsaved editor buffers compared to HEAD. Untracked files are excluded. |
| Staged | Index compared to HEAD. Open a finding to inspect the staged copy in a virtual document. No worktree diagnostics are published for this mode. |
| Active file | One existing JS/TS file in this workspace, including untracked files. If Git cannot provide a baseline, newness is unknown. |
| Review npm dependencies | Root `package.json` and `package-lock.json`, including unsaved buffers. Compares against HEAD when available. |
| Public field contracts | Enter the top-level function name and exact public keys for the current file. The contract is stored in VS Code workspace state. |

Review results label new, existing and unknown findings. A source edit invalidates diagnostics. Opening a finding or preview rechecks the captured content. Use **Draft prompt** for an editable local note. Nothing is sent to a coding agent.

### Example contract

On a TypeScript file with a function like the following, set the function to `publicProfile` and the fields to `id, name`.

~~~ts
export function publicProfile(p: {id: string, name: string, internalNote: string}) {
  return {id: p.id, name: p.name, internalNote: p.internalNote};
}
~~~

The rule checks explicit object returns. It can preview removal of one extra property in simple cases. Ambiguous functions, computed keys, spreads and nontrivial returns are unsupported. Static revalidation checks parsing and resulting findings. **An approved fix changes only the open editor. DeepReview never saves source files, stages changes, commits or pushes.**

### Validate a proposed fix in isolation

Expand a fixable finding, choose **Validate in isolation** and confirm **Validate copies**. The built-in sample skips the confirmation. Validation works offline without Ollama, Docker or your project's dependencies.

The validator reconstructs the same proposal as **Preview fix**. It requires a single approved field contract in the file and a simple return mapping like the example above. It extracts only the selected mapping, checks its syntax and runs it before and after the change in two fresh QuickJS WebAssembly instances. The guest receives synthetic plain objects and has no host APIs, file access, network or module loader. Each run has a 4 MiB guest heap, 128 KiB stack and 500 ms execution budget. A separate worker limits the overall task.

A passing result means all four original outputs included the extra field and every proposed output preserved exactly the approved keys and values. Expand **Validation details** to see the checks and fingerprints for the snapshot, candidate and runtime. Unsupported or incomplete checks stay unverified. The check cannot establish behavior with getters, callers, side effects or real application data. No project tests, install scripts or model-generated code run.

### Apply a verified fix and undo it

To try this locally, copy the example above into a new `profile.ts` in a trusted folder. Use a saved UTF-8 file without a byte order mark, with consistent line endings. Turn off VS Code Auto Save before continuing. The built-in sample and staged reviews stay read-only.

1. Run **DeepReview: Set Public Fields for Current File**. Enter `publicProfile`, then `id, name`. The extension reviews the active file.
2. Expand the finding. Use **Preview fix** to inspect the diff, then **Validate in isolation** and **Validate copies**. A passing check makes **Review and apply** available on a complete working or active-file review.
3. Inspect the proposed removal and choose **Apply to editor**. Each prompt is single-use and expires after 90 seconds. Cancellation, a modified review, an unsaved target or an editor version change blocks the edit. AI suggestions cannot be applied.
4. DeepReview compares the resulting editor text with the validated candidate and rescans the file. Check the status at the top of Review. You control when to save. If you save unchanged text, DeepReview checks the saved file against the candidate.
5. To reverse the change, select **Undo fix** and confirm **Undo in editor**. Undo restores the removed field, which could expose the private value again. The extension checks the document version, current text and disk contents first. Later edits disable this action. Compare the original and proposed versions with your current text to resolve differences manually.

Only the latest repair is retained in memory. Dismissing the record, clearing the review, closing the document, changing workspace or reloading the extension discards the guarded undo option. An incomplete recheck leaves the edit visible for inspection. You can still undo if the result is unchanged.

### Optional contextual AI review

1. Start a trusted local Ollama service with an installed GGUF chat model supporting structured output and local model selection. DeepReview contacts only `127.0.0.1:11434` for model review. It never downloads a model or falls back to a hosted service. See Ollama's [structured output guide](https://docs.ollama.com/capabilities/structured-outputs) and [cloud controls](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features).
2. Run a code review and choose **Preview request** for one file or **Preview with imports** for additional context. Select a primary file and model if prompted. Looking up installed models sends no source. Inspect the numbered excerpts and expand **Exact request body** to see everything that would be sent.
3. Choose **Review with Ollama** and **Send once** to submit the preview. You can discard it or cancel the task. The preview expires after four minutes. Cancellation cannot retract a request already delivered. A changed snapshot requires a fresh review.
4. Use **Inspect line** to check the quoted code. Up to three suggestions appear separately from rule findings. DeepReview checks their structure, line numbers and quoted excerpts. You still need to verify the interpretation. A rejected or empty response does not indicate that the change is safe.

The context budget is 8 KiB with up to 70 numbered lines per side. It favors changed code, nearby declarations, same-file calls and static rule evidence. It can include public field contracts. The context builder omits file paths, comments and literal contents, and withholds some sensitive or unsupported files. **Identifiers and code structure can still reveal private information.** DeepReview keeps requests, suggestions and validation results in memory for the review, separate from saved activity. A process listening on the local port can read and retain requests. Verify the service and inspect the preview before sharing.

### Cross-file reasoning

**Preview with imports** looks for direct relative ES imports in the primary file. For example, when a caller passes a profile to a formatter, the model can inspect the caller alongside the imported formatter's exported declaration. The preview shows which local file supplied each excerpt. The model receives anonymous module labels, import bindings and redacted lines. Suggestions must quote a primary-file line.

DeepReview considers up to four import groups and includes at most two modules, each limited to four bindings, 16 lines and 1,200 bytes within the overall 8 KiB budget. Extra files must be tracked in Git. Staged reviews read imported code from the index. Working and file reviews skip additional dirty files outside the original review. Changes invalidate pending or in-flight requests. Ambiguous imports, aliases configured in a build tool, dynamic imports, transitive imports and package resolution are outside this check. A missing excerpt can change the model's interpretation.

### Review npm dependencies offline

Choose **Review npm dependencies** in the sidebar. This works without Ollama or an internet connection. DeepReview checks plaintext transport, credentials in HTTP URLs, Git sources without a full commit pin, unrestricted requests, missing integrity values, install lifecycle metadata and disagreement between the root manifest and lockfile. A script notice describes a capability. DeepReview never installs packages, runs their scripts or sends manifests to a model.

For known advisories, select **Choose OSV file…** and pick a trusted local JSON file. Supply one [OSV record](https://ossf.github.io/osv-schema/) or an array of records from a source you maintain. Use extracted npm JSON records from an [OSV data export](https://google.github.io/osv.dev/data/) when preparing a subset. The file picker accepts JSON, not ZIP archives. No database is bundled or automatically updated.

DeepReview matches pinned npm names and versions against explicit version lists and supported SEMVER ranges. Matches are high review priority. This does not establish CVSS severity, exploitability or reachability. The report identifies the selected catalog by its SHA-256 digest and shows the newest included record modification date. That date cannot establish when the data was last synchronized. Verify coverage and freshness independently. A report with zero matches only describes the records supplied. Missing or invalid advisory data produces incomplete coverage.

The scope is the workspace root, with a 256 KiB manifest and a 4 MiB npm v2 or v3 lockfile. Unsupported entries, shrinkwrap precedence and missing inputs are reported as coverage gaps. Integrity checks look for metadata only. Artifact bytes are never downloaded or verified. The local advisory file is limited to 16 MiB and 10,000 records. Parser depth, item and matching limits also apply.

### Coverage and limits

Built-in rules cover explicit field contracts, possible hardcoded credentials, sensitive console arguments, dynamic HTML assignments, async forEach callbacks, direct conditional assignments and equality checks against NaN. Additional rules flag dynamic arguments to global eval and Function, dynamic commands passed through recognized Node child process APIs, and explicit disabling of TLS verification in supported Node clients or environment assignments. These checks use syntax and local bindings. They do not follow arbitrary data flow or prove whether a code path runs. Expect missed issues and false positives. Full project type checking and comprehensive secret scanning are outside this preview.

Working and staged modes require the actual Git root with a local .git directory. Linked worktrees, remote sessions, multi-root folders and virtual workspaces are outside this pilot. Binary files, linked files, generated directories, unresolved conflicts and deleted files are not analyzed. Discovery is bounded to 25,000 paths per Git listing and 2,000 candidate source files or about 64 MiB of reads. Analysis is limited to 100 files, 256 KiB per file, 4 MiB per side and 200 findings. Check the coverage panel for exclusions. Working reviews do not enumerate unrelated non-source edits.

## Activity, privacy and controls

- Recording starts only from **Start tracked session** after confirmation. The extension launches a new interactive Claude Code terminal with a temporary settings file. It never attaches to an existing terminal or changes global Claude settings. Use a current CLI supporting command hooks with `args`. Windows requires native node.exe and claude.exe on PATH.
- The observer receives hook data locally. It keeps coarse tool and file categories, opaque aliases, event times and reported statuses. It discards raw prompts, document content, outputs, shell arguments and original path strings. A same-user process can tamper with the local environment. Hook evidence is a report, not independent proof of authorship or process execution.
- **Stop tracking** closes the observer and removes its temporary files. The Claude terminal stays open. Claude has its own network access, permissions and data policies. This extension neither grants nor refuses tool requests.
- Activity is held in memory until you explicitly save. The library holds up to 50 encrypted records per workspace, with up to 1,000 events per record. AES-256-GCM keys are held by VS Code SecretStorage. Entries expire after 30 days, enforced when the library is opened or saved. Delete removes the local record. Backups and exports are independent.
- Import accepts the minimized v1 JSONL schema only. Raw provider transcripts are rejected. Imported evidence is unverified. Export writes unencrypted JSONL to a new file you select. Review it before sharing.
- Local code snapshots are short-lived in memory. Open virtual documents and drafted prompts may be visible to other extensions and normal editor history. Avoid inspecting sensitive files in untrusted environments.

### Back up or restore saved sessions

Open **Library → Back up** and select a new local `.drb` file outside the repository. This includes all readable, unexpired saved sessions. An empty library or an unreadable entry blocks backup. Keep the file private. The file contains encrypted records and opaque identifiers. Record counts and sizes are visible. Backups persist until you delete them.

Choose **Library → Restore** in the original workspace and VS Code profile. Restore needs the original workspace storage location, the original SecretStorage key and a filesystem supporting hard links, such as NTFS. A backup alone cannot recover a lost key. Restore can bring back deleted sessions. It checks the entire archive before publishing any record, skips expired and identical records, and refuses conflicts. If a write fails, retry the same file to add the remaining sessions. The original 30-day expiry still applies.

Use **DeepReview: Preview Local Diagnostics** to inspect session counters, review timing buckets, current coverage and recording status in a read-only editor. Sample reviews are excluded from the counters. Diagnostics stay local. Inspect them before sharing.

## Verify a development checkout

After the quick start, run the following checks from the repository root. Rebuild the package after source changes so the bundle and desktop tests run the latest code.

~~~sh
npm run format:check
npm test
npm run package
npm run verify:artifact
npm run test:artifact
npm run test:bundle
npm run test:host
npm run test:pilot
~~~

Run `npm run pilot` for the whole local sequence with mandatory tests. A failed or skipped required test stops the run. See the [pilot checklist](docs/pilot.md) for the evidence, limitations and rollback procedure.

Packaging checks every VSIX entry and writes `dist/SHA256SUMS` and `dist/sbom.cdx.json`. Keep a trusted copy of the checksum separately. These local files do not prove publisher identity.

The bundle test uses a local HTTP fixture for the model protocol and runs the packaged validation worker. It does not measure real model accuracy. The host smoke test starts VS Code in a temporary profile with a synthetic Git repository and leaves your normal profile unchanged. If the test cannot find the editor, set `VSCODE_EXECUTABLE` to the full path of the desktop executable.

### Optional live model check

After building, run `npm run test:ollama -- --list` to check the local service without requesting inference. To test one installed model, replace `name:tag` in `npm run test:ollama -- name:tag` with its exact inventory entry. This command sends the built-in fictional profile to that model. It fails if the reply is malformed or lacks a citation to the extra field on the expected line. A pass demonstrates one example and cannot establish general review accuracy.

### Command line

From the project you want to review, invoke the built CLI by its absolute path.

~~~sh
node /path/to/dist/cli.cjs
node /path/to/dist/cli.cjs --staged --json
node /path/to/dist/cli.cjs --file src/profile.ts
node /path/to/dist/cli.cjs --dependencies --json
node /path/to/dist/cli.cjs --dependencies --osv /path/to/npm-advisories.json --json
~~~

CLI checks use built-in rules only. Exit 0 indicates a complete supported review with no new high-impact findings, 1 indicates at least one new high-impact finding, 2 means usage or capture error, and 3 means coverage is incomplete. Exit 1 takes precedence over 3.

Without an OSV file, `--dependencies` still runs all local metadata checks and returns 3 unless a new high-priority finding takes precedence. JSON results include `advisories` for npm reviews. The CLI never invokes a model.

## Project guide

| Location | Purpose |
| --- | --- |
| [VS Code extension](apps/vscode) and [sidebar](media) | Editor commands, diagnostics, review controls and activity history |
| [Command line](apps/cli) | Built-in review rules for local scripts |
| [Shared packages](packages) | Git snapshots, rules, AI context, local provider, validation and activity storage |
| [Tests](tests) and [scripts](scripts) | Automated checks, packaging and desktop verification |
| [Changelog](CHANGELOG.md) and [design packet](docs/blueprint/README.md) | Implemented changes and the proposed roadmap |

The [original concept](docs/original-concept.md) describes an earlier website analysis idea. Its setup instructions and the legacy `fredo.py` file are unrelated to this extension. The web platform, GitHub App, multi-file repairs and hosted reasoning remain future work. Bundled TypeScript and QuickJS license notices are included in the package.

## Phase 2 operations

Run `docker compose up -d --build --wait review` then `docker compose --profile test run --build --rm browser`. The unprivileged service listens on localhost port 8080. The browser checks an invalid comparison and its correction. Stop with `docker compose down`.

GitHub Actions builds the VSIX separately from the web release. On a green run, download the checker artifact into an empty directory, link the existing Vercel project there and run `vercel deploy`. Run `SITE=https://preview.example python web-check/browser.py` from the checkout against an accessible preview with Playwright Chromium installed. For protected previews use authenticated Vercel CLI requests to health and review first. Promote with `vercel promote <verified-url>` only if the catalog loads and the finding counts are 1 and 0. Promote the previous known-good deployment to restore the bundle and its matching rules database as one unit. No extension install is part of this operation.

### Verified delivery workflow

Run the workflow on the default branch. Dispatch builds a protected preview after tests pass. Select the promotion input only for a production release. The delivery job uses the same tested artifact, checks the preview, stages production without moving the alias, verifies readiness and promotes the candidate. Set VERCEL_PROJECT_ID and VERCEL_ORG_ID as GitHub variables and provide a scoped VERCEL_TOKEN secret through the selected preview or production environment. These credentials are unnecessary for pull-request checks. If a release must be reversed, promote the previous verified deployment with its compatible storage settings.
