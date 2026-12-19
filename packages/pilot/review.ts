import { review } from '../review';
import { fixtures } from './fixtures';
import type { Finding, Snapshot } from '../contracts';

// Wilson score interval. A missing denominator provides no evidence.
function rate(numerator: number, denominator: number) {
  if (!denominator) return { numerator, denominator, rate: null, interval95: null };
  const z = 1.959963984540054;
  const fraction = numerator / denominator;
  const center = numerator + (z * z) / 2;
  const margin = z * Math.sqrt(numerator * (1 - fraction) + (z * z) / 4);
  return {
    numerator,
    denominator,
    rate: fraction,
    interval95: [
      numerator ? (center - margin) / (denominator + z * z) : 0,
      numerator === denominator ? 1 : (center + margin) / (denominator + z * z),
    ],
  };
}

// No supplied report data is echoed back. Only fixed fixture names, counters
// and synthetic labels may leave this evaluation. Errors count against recall.
export function evaluateReview(scan: typeof review = review) {
  const pairs = fixtures();
  const failures = new Set<string>();
  const rules = new Map<string, { issues: number; matched: number }>();
  let high = 0,
    confirmed = 0,
    noisy = 0,
    matched = 0,
    missedScans = 0,
    missedControls = 0,
    duplicates = 0,
    unexpected = 0;
  for (const pair of pairs) {
    const path = pair.name + '.ts';
    const [lead, suffix, extra] = pair.changed.split('§');
    if (suffix === undefined || extra !== undefined) throw new Error('Expected one synthetic issue label');
    const lines = lead.split('\n');
    const line = lines.length;
    const column = lines.at(-1)!.length + 1;
    const counts = rules.get(pair.rule) ?? { issues: 0, matched: 0 };
    rules.set(pair.rule, counts);
    counts.issues++;
    for (const clean of [false, true]) {
      const label = pair.name + (clean ? '-control' : '-issue');
      const snapshot: Snapshot = {
        digest: label,
        mode: 'changes',
        excluded: [],
        files: [
          {
            path,
            baseline: pair.before === null ? 'new' : 'known',
            before: pair.before,
            after: clean ? pair.control : lead + suffix,
          },
        ],
      };
      let findings: Finding[];
      try {
        const report = scan(snapshot, pair.policy);
        if (report.digest !== label || report.excluded.length || !report.checks.length)
          throw new Error('Incomplete fixture scan');
        findings = report.findings;
      } catch {
        missedScans++;
        if (clean) missedControls++;
        failures.add(label);
        continue;
      }
      let hit = false,
        noisyControl = false;
      for (const f of findings) {
        if (f.severity === 'high') {
          high++;
          if (clean) noisyControl = true;
        }
        const same =
          !clean &&
          f.rule === pair.rule &&
          f.path === path &&
          f.line === line &&
          f.column === column &&
          f.status === 'introduced';
        if (!same || f.severity !== pair.severity || hit) {
          if (same && hit) duplicates++;
          else unexpected++;
          failures.add(label);
          continue;
        }
        hit = true;
        if (f.severity === 'high') confirmed++;
        counts.matched++;
        matched++;
      }
      if (noisyControl) noisy++;
      if (!clean && !hit) failures.add(label);
    }
  }
  // A stricter regression gate than the proposed field thresholds: any
  // unexpected finding, missed label, duplicate, or coverage gap fails.
  return {
    passed: failures.size === 0 && confirmed >= 50 && pairs.length >= 60 && rules.size >= 10,
    evidence: 'synthetic-regression-only',
    pairs: pairs.length,
    changes: pairs.length * 2,
    highPrecision: rate(confirmed, high),
    supportedRecall: rate(matched, pairs.length),
    // An unscanned control cannot be credited as quiet. Missed positive
    // cases always remain in the recall denominator.
    cleanNoise: rate(noisy, pairs.length - missedControls),
    byRule: Object.fromEntries(Array.from(rules, ([rule, c]) => [rule, rate(c.matched, c.issues)])),
    duplicates,
    missedScans,
    missedControls,
    unexpected,
    failures: [...failures],
  };
}
