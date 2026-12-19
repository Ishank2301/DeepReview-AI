# DeepReview AI · Design packet

This packet describes the proposed product. For the current extension, supported features and setup, see the [project README](../../README.md). The [original concept](../original-concept.md) preserves the earlier description from [f20fbe4](https://github.com/Ishank2301/DeepReview-AI/tree/f20fbe4).

## Where to start

1. Read [the product and engineering blueprint](blueprint.md). The numbered chapters match the PDF pages. The research comparison is on pages 4–5, the interface design on 6–9 and the implementation plan on 10–23.
2. Open [the offline walkthrough](walkthrough.html) in a browser. It uses fictional data. It makes no network requests and does not inspect any workspace.
3. Review [the enhanced research brief](brief.md) for assumptions and the delegated tasks. Market comparisons describe published capabilities as of 17 December 2026. They do not imply independent testing.
4. Inspect the [event schema](contracts/event.schema.json), [sample events](contracts/session-S17.jsonl), [local schema](contracts/storage.sql) and [smoke tests](contracts/verify.py). These are proposed engineering contracts for a subset of the system.

## Five-minute product review

| Try this | What to look for |
| --- | --- |
| Open Activity and choose Replay step by step. | The summary changes as evidence arrives. Each highlighted event ID opens its source. |
| Compare E06, E07 and E09. | A permission request stays unlinked. A rejection has a call ID. Completion of another shell tool leaves the actual test outcome unknown. |
| In Review, choose Preview fix in VS Code. | Review the exact proposed line. Allow the simulated validation, inspect both columns, then apply and undo the sample edit. |
| Select Test fails, File changes or No sandbox. | The sample disables Apply in all three cases. The scenarios are independent simulations. |
| In Library, search for profile and select Rejected permission. | S17 is the only matching record. Downloading the example exports the ten synthetic events to a local JSON file. |
| Choose Setup and Try diff only. | The review still works and agent evidence is unavailable. Reset demo restores the original fictional state. |

## Contract verification

Run the following from the directory containing this README using Python 3.11+, the jsonschema 4.x package with format checking, and SQLite with JSON and FTS5 support.

~~~sh
python contracts/verify.py
~~~

These smoke tests use an in-memory database. They check record shape, explicit unknowns, rejection of extra fields, duplicate IDs, search, workspace mismatches, single-use grant bookkeeping and logical deletion. They do not test filesystem isolation, encryption, actual agent actions, security detection accuracy or live editor writes.

## Interpretation and boundaries

- S17 is a fictional session. D1 stands for product documentation, F1 for the source file. The walkthrough supplies human-readable labels from a hardcoded example. The stored event fixture contains aliases only.
- Receipt timestamps are separate from optional source timestamps. The event subset demonstrates tool, permission and diff evidence. Session lifecycle is represented by the session table. Use the blueprint’s capture matrix to design future adapter-specific fields.
- The public field policy P01 is supplied by the fictional application owner. A field name alone cannot establish that a response is private. The sample code is explanatory and has never been run against a real service.
- The SQL is a logical model. Production needs a protected database key, a trusted ingestion boundary, atomic migrations, sealed evidence, retention enforcement, controlled index cleanup and a privacy review. Schema validation is one layer of the collector.
- The extension and CLI are available as a local preview. The extension supports applying and undoing a verified public-field removal. The offline walkthrough uses a simulation. See the [changelog](../../CHANGELOG.md) for implemented features. The timeline, price points and quality thresholds are hypotheses.
