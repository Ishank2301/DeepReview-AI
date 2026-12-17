# DeepReview AI

**0.2.0 · Local preview for VS Code desktop**

Review JavaScript and TypeScript changes before committing. Inspect a finding, open its exact location, or draft a follow-up prompt. An optional Claude Code observer describes reported tool actions and permission requests. The static review works without recording, accounts, model access or an internet connection.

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
| Public field contracts | Enter the top-level function name and exact public keys for the current file. The contract is stored in VS Code workspace state. |

Review results label new, existing and unknown findings. A source edit invalidates diagnostics. Opening a finding or preview rechecks the captured content. Use **Draft prompt** for an editable local note. Nothing is sent to a coding agent.

### Example contract

On a TypeScript file with a function like the following, set the function to `publicProfile` and the fields to `id, name`.

~~~ts
export function publicProfile(p: {id: string, name: string, internalNote: string}) {
  return {id: p.id, name: p.name, internalNote: p.internalNote};
}
~~~

The rule checks explicit object returns. It can preview removal of one extra property in simple cases. Ambiguous functions, computed keys, spreads and nontrivial returns are unsupported. Static revalidation checks parsing and resulting findings. **DeepReview never applies these proposals, saves source files, commits or pushes.**

### Validate a proposed fix in isolation

Expand a fixable finding, choose **Validate in isolation** and confirm **Validate copies**. The built-in sample skips the confirmation. Validation works offline without Ollama, Docker or your project's dependencies.

The validator reconstructs the same proposal as **Preview fix**. It requires a single approved field contract in the file and a simple return mapping like the example above. It extracts only the selected mapping, checks its syntax and runs it before and after the change in two fresh QuickJS WebAssembly instances. The guest receives synthetic plain objects and has no host APIs, file access, network or module loader. Each run has a 4 MiB guest heap, 128 KiB stack and 500 ms execution budget. A separate worker limits the overall task.

A passing result means all four original outputs included the extra field and every proposed output preserved exactly the approved keys and values. Expand **Validation details** to see the checks and fingerprints for the snapshot, candidate and runtime. Unsupported or incomplete checks stay unverified. The check cannot establish behavior with getters, callers, side effects or real application data. No project tests, install scripts or model-generated code run.

### Optional contextual AI review

1. Start a trusted local Ollama service with an installed GGUF chat model supporting structured output and local model selection. DeepReview contacts only `127.0.0.1:11434` for model review. It never downloads a model or falls back to a hosted service. See Ollama's [structured output guide](https://docs.ollama.com/capabilities/structured-outputs) and [cloud controls](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features).
2. Run a review and choose **Preview request**. Select a file and model if prompted. Looking up installed models sends no source. Inspect the numbered excerpts and expand **Exact request body** to see everything that would be sent.
3. Choose **Review with Ollama** and **Send once** to submit the preview. You can discard it or cancel the task. The preview expires after four minutes. Cancellation cannot retract a request already delivered. A changed snapshot requires a fresh review.
4. Use **Inspect line** to check the quoted code. Up to three suggestions appear separately from rule findings. DeepReview checks their structure, line numbers and quoted excerpts. You still need to verify the interpretation. A rejected or empty response does not indicate that the change is safe.

The context budget is 8 KiB with up to 70 numbered lines per side. It favors changed code, nearby declarations, same-file calls and static rule evidence. It can include public field contracts. The context builder omits file paths, comments and literal contents, and withholds some sensitive or unsupported files. **Identifiers and code structure can still reveal private information.** DeepReview keeps requests, suggestions and validation results in memory for the review, separate from saved activity. A process listening on the local port can read and retain requests. Verify the service and inspect the preview before sharing.

### Coverage and limits

Built-in rules cover explicit field contracts, possible hardcoded credentials, sensitive console arguments, dynamic HTML assignments, async forEach callbacks, direct conditional assignments and equality checks against NaN. They use syntax patterns with a bundled TypeScript parser. Expect both missed issues and false positives. Semantic type checking, dependency analysis and comprehensive secret scanning are outside this preview.

Working and staged modes require the actual Git root with a local .git directory. Linked worktrees, remote sessions, multi-root folders and virtual workspaces are outside this pilot. Binary files, linked files, generated directories, unresolved conflicts and deleted files are not analyzed. Discovery is bounded to 25,000 paths per Git listing and 2,000 candidate source files or about 64 MiB of reads. Analysis is limited to 100 files, 256 KiB per file, 4 MiB per side and 200 findings. Check the coverage panel for exclusions. Working reviews do not enumerate unrelated non-source edits.

## Activity, privacy and controls

- Recording starts only from **Start tracked session** after confirmation. The extension launches a new interactive Claude Code terminal with a temporary settings file. It never attaches to an existing terminal or changes global Claude settings. Use a current CLI supporting command hooks with `args`. Windows requires native node.exe and claude.exe on PATH.
- The observer receives hook data locally. It keeps coarse tool and file categories, opaque aliases, event times and reported statuses. It discards raw prompts, document content, outputs, shell arguments and original path strings. A same-user process can tamper with the local environment. Hook evidence is a report, not independent proof of authorship or process execution.
- **Stop tracking** closes the observer and removes its temporary files. The Claude terminal stays open. Claude has its own network access, permissions and data policies. This extension neither grants nor refuses tool requests.
- Activity is held in memory until you explicitly save. The library holds up to 50 encrypted records per workspace, with up to 1,000 events per record. AES-256-GCM keys are held by VS Code SecretStorage. Entries expire after 30 days, enforced when the library is opened or saved. Delete removes the local record. Backups and exports are independent.
- Import accepts the minimized v1 JSONL schema only. Raw provider transcripts are rejected. Imported evidence is unverified. Export writes unencrypted JSONL to a new file you select. Review it before sharing.
- Local code snapshots are short-lived in memory. Open virtual documents and drafted prompts may be visible to other extensions and normal editor history. Avoid inspecting sensitive files in untrusted environments.

## Verify a development checkout

After the quick start, run the following checks from the repository root. Rebuild the package after source changes so the bundle and desktop tests run the latest code.

~~~sh
npm run format:check
npm test
npm run package
npm run test:bundle
npm run test:host
~~~

The bundle test uses a local HTTP fixture for the model protocol and runs the packaged validation worker. It does not measure real model accuracy. The host smoke test starts VS Code in a temporary profile with a synthetic Git repository and leaves your normal profile unchanged. If the test cannot find the editor, set `VSCODE_EXECUTABLE` to the full path of the desktop executable.

### Optional live model check

After building, run `npm run test:ollama -- --list` to check the local service without requesting inference. To test one installed model, replace `name:tag` in `npm run test:ollama -- name:tag` with its exact inventory entry. This command sends the built-in fictional profile to that model. It fails if the reply is malformed or lacks a citation to the extra field on the expected line. A pass demonstrates one example and cannot establish general review accuracy.

### Command line

From the project you want to review, invoke the built CLI by its absolute path.

~~~sh
node /path/to/dist/cli.cjs
node /path/to/dist/cli.cjs --staged --json
node /path/to/dist/cli.cjs --file src/profile.ts
~~~

CLI checks use built-in rules only. Exit 0 indicates a complete supported review with no new high-impact findings, 1 indicates at least one new high-impact finding, 2 means usage or capture error, and 3 means coverage is incomplete. Exit 1 takes precedence over 3.

## Project guide

| Location | Purpose |
| --- | --- |
| [VS Code extension](apps/vscode) and [sidebar](media) | Editor commands, diagnostics, review controls and activity history |
| [Command line](apps/cli) | Built-in review rules for local scripts |
| [Shared packages](packages) | Git snapshots, rules, AI context, local provider, validation and activity storage |
| [Tests](tests) and [scripts](scripts) | Automated checks, packaging and desktop verification |
| [Changelog](CHANGELOG.md) and [design packet](docs/blueprint/README.md) | Implemented changes and the proposed roadmap |

The [original concept](docs/original-concept.md) describes an earlier website analysis idea. Its setup instructions and the legacy `fredo.py` file are unrelated to this extension. The web platform, GitHub App, automated patch application and hosted reasoning remain future work. Bundled TypeScript and QuickJS license notices are included in the package.
