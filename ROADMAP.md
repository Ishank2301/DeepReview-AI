# DeepReview AI engineering roadmap

[Setup and current behavior](README.md) · [Live application](https://ishank-deepreview.vercel.app/) · [API health](https://ishank-deepreview.vercel.app/api/health)

The VS Code extension reviews local workspace changes. The hosted checker accepts a single TypeScript snippet and displays guidance from a read-only SQLite catalog. Keep these release paths separate. The steps below are proposed work, ordered by dependency.

## Phase 1 · Immediate hardening and technical debt

- [x] Replace the regular expression in `web-check/prepare.mjs` with explicit metadata shared with `packages/review/rules.ts`. Build a fresh database, check unique IDs and compare the exact set with the enabled rules. A row count of three alone cannot detect a substituted rule.
- [x] Move database opening in `web-check/review.ts` inside guarded error handling. Return 503 for a missing catalog and reserve 422 for unprocessable source. Add a typed request boundary and include the web handler in a dedicated type check. The root TypeScript configuration currently omits it.
- [x] Make the 50-result cap visible. Traverse in source order before truncating, since the current stack visits later siblings first. Test malformed input, blank text and the 18,000-character boundary.

**Acceptance** — A fixture with 52 independent findings returns the first 50 in source order and a truncation notice. A missing catalog yields a controlled response without a local path. A corrected NaN comparison clears its finding.

**Phase 1 verification** — Run `npm run test:web` for malformed and boundary inputs, ordering, truncation and corrupted or missing rule catalogs. The extension suite remains available through `npm test`.

## Phase 2 · Production infrastructure and CI/CD

- [x] Add a multi-stage Dockerfile for the web checker. Build with Node 24, the lockfile and esbuild. Copy only the bundle, read-only catalog, HTML and a small HTTP adapter into an unprivileged runtime. Use Docker Compose to run the adapter and browser checks without mounting a developer workspace.
- [x] Run `npm ci --ignore-scripts`, `npm run format:check`, `npm test` and the web type and contract suites on GitHub Actions. Keep the VSIX packaging and host tests in a separate display-enabled job using `npm run pilot`. Verify that sample review and guarded undo still work.
- [x] Deploy the generated web directory to a Vercel preview. Probe `/api/health`, submit a harmless example and its correction, then promote the same artifact. Keep a previous bundle and its database together for rollback.

**Acceptance** — A clean build produces a matching rule catalog and client. A failed web smoke test blocks promotion. A release drill restores the last passing bundle without changing installed extensions.

**Phase 2 verification** — The web and extension jobs passed, including 99 core tests, packaging, the desktop host and the Compose browser. The protected preview returned one finding and then zero for the correction. The live checker passed Chrome verification. Retain the prior bundled catalog for rollback.

## Phase 3 · Observability and benchmarking

- [ ] Emit structured events for build ID, status, rule count, input size bucket and parse time. Exclude snippets, paths, tokens and finding text. For opt-in local Ollama reviews, measure time to first result, total latency and provider-reported token counts separately. Leave unavailable counts unknown.
- [ ] Extend `tests/review.test.ts` with paired positive and negative examples. Run the same correctness fixtures through the HTTP adapter. Measure per-rule precision, recall and p50/p95 latency for short and near-limit inputs. Separate cold starts from warm runs.

**Acceptance** — Publish a versioned baseline with sample sizes. Require parity for the shared fixtures and investigate any warm p95 increase above 20% on the same runner. Verify that a unique test string is absent from logs.

## Phase 4 · Advanced feature expansion

- [ ] Add an optional before-and-after view for two pasted snippets. Reuse the distinction between existing and introduced findings in `packages/review/index.ts`. Display incomplete coverage if either input fails to parse.
- [ ] Offer local feedback on false positives by rule ID. Let users preview an anonymized export before sharing it. Promote reviewed examples into the benchmark corpus only with consent.

**Acceptance** — Moving unchanged code produces no new warning. Adding an async forEach produces one new warning. The comparison leaves no stored source and never applies edits to a workspace.
