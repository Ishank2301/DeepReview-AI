# Local pilot checklist

This checklist covers the local preview in [blueprint chapters 19–21](blueprint/blueprint.md). A successful regression run is only one input to a pilot decision. Keep the preview unsigned and local until publisher signing and independent review are in place.

## Reproduce a run

Use a trusted development checkout, Node 24, Git and VS Code desktop. Run the [setup](../README.md#quick-start-from-github) first. Use a local filesystem with hard links and permission to test symbolic links or Windows junctions. The hook replay needs local process and IPC access. The desktop test creates a disposable VS Code profile and a synthetic Git repository.

~~~sh
npm run pilot
~~~

The command checks formatting, compiles, packages and verifies the extension. It stops on failed, skipped or pending unit tests, then exercises malformed packages, the worker, a local model protocol fixture, the VS Code host and the synthetic pilot checks. Run only the last checks with `npm run test:pilot` after a fresh package. Never treat a file from a previous run as a new pass. Check the command exit status and match the report's version, generation time and SHA-256 to the VSIX under consideration.

| Evidence | What to inspect |
| --- | --- |
| `dist/pilot.json` | Aggregate synthetic results, denominators, Wilson 95% intervals, deterministic fixture names on failure, timing samples and pending field evidence. |
| `dist/sbom.cdx.json` | CycloneDX inventory for dependencies contributing code to the VSIX. npm package hashes are the lockfile's SHA-512 integrity values. The application hash covers the built VSIX. Build-only dependencies and the separate CLI are outside this inventory. |
| `dist/SHA256SUMS` | SHA-256 of both files distributed together, the VSIX and its inventory. Preserve these values independently on a trusted system. |
| `dist/releases/<version>-<sha256>/` | A retained build with the same archive, inventory and checksums. Local builds accumulate until you remove them. A retained build may still have failed a later test. |

## Interpret results

- **Static review.** Each TypeScript case has an issue and a clean change. A match requires the expected rule, file, line, column, severity and introduced status. One finding can satisfy one label. Unexpected findings, duplicates, misses and incomplete scans block regression approval. Check every class separately. The pairs are synthetic and visible to maintainers. Correlated variants cannot establish production accuracy.
- **Patch safety.** The required suite exercises 1,000 simulated approval races across apply and undo, plus explicit rejection, stale validation, expiry and replay. The desktop test exercises real editor actions on disposable fixtures. Neither establishes zero risk in all editors.
- **Capture.** The replay starts the packaged hook as a child process and feeds fictional events through the local observer. It checks ordered phases, duplicates, denial, interrupted calls, missing exit status, sensitive targets, a malformed event and a privacy marker. A marker leak, unexpected output or any missing or unexpected event fails this check. Claude is never launched by this replay.
- **Timing.** The local report measures the p95 of 20 warm engine scans over 20 synthetic files totaling 500 lines per revision. Git capture, VS Code UI, models and isolated validation are excluded. Hook timing includes process startup and shutdown, including retries in the sample. Compare measurements on the same host. Timing misses are visible in `belowTarget` and need investigation before pilot approval. Local hardware measurements are informational in the automated regression command.
- **Privacy.** Inspect **DeepReview: Preview Local Diagnostics** before sharing any numbers. No automatic upload is part of the pilot. Stop a rollout on unexpected writes, disclosures, invented permissions or unexplained coverage loss.

## Recovery drill

Use a disposable local workspace. Import the minimized fictional session from `docs/blueprint/contracts/session-S17.jsonl`. Save it, create a new encrypted backup outside the repository, delete the saved copy and restore the backup. Check the original event count, creation time and permission outcomes. Repeat restore and confirm there is only one copy. A different workspace must refuse the archive. Keep the original workspace storage and key until recovery has been confirmed. Remove the test backup when finished.

## Roll back the extension

1. Stop tracking, save or discard pending editor edits manually and back up saved sessions. Keep the current workspace and VS Code profile.
2. Select a previously tested retained folder. Compare its archive and inventory hashes with separately trusted copies of the checksums. Run `npm run verify:artifact -- <version>-<sha256>` with the exact folder name. The command checks the retained files independently of current sources. Local checksums do not authenticate the publisher.
3. Use **Extensions → Install from VSIX…** with that folder's `deepreview-ai.vsix`, reload, verify the version, then review a sample. Confirm the library opens before resuming. Version 0.5.0 keeps the v1 record format. Backups require a version that supports restore.

## Evidence still required

Before claiming the blueprint's pilot gates, obtain independent blinded labels and hold out repositories before tuning. Include at least 60 issues and 60 clean changes across 12 repositories, with at least 50 high-priority predictions. Assess high precision of at least 90%, supported recall of at least 80%, clean high-alert noise of at most 5%, and publish uncertainty. Repeat capture with consent against pinned live provider versions, document unavailable evidence and check the 99% target. Measure end-to-end latency on the proposed 4-core, 16 GB reference machine. Review package signing, privacy and rollback independently. Collect voluntary feedback on repeat usage before moving to hosted team features.
