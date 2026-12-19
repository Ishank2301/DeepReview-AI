import { posix } from 'node:path';
import ts from 'typescript';
import type { Snapshot, Report } from '../contracts';
import { identifier, redact, type Redacted } from './redact';

type Binding = { imported: string; local: string; line: number };
type Span = { start: number; end: number };
export type Excerpt = { id: string; bindings: Binding[]; rows: [number, string][] };
type Links = { files: Map<string, Binding[]>; limited: boolean };
const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];
const maxRelated = 2;
const maxCandidates = 4;
const maxBindings = 4;
const maxRows = 16;
const maxBytes = 1200;

export function safePath(path: string) {
  return (
    !!path &&
    path.length <= 1024 &&
    !/(?:^|\/)(?:\.|node_modules\/|dist\/|out\/|build\/|vendor\/|coverage\/)|[\\:*?"<>|\p{Cc}\p{Cf}]|^\/|\/\//iu.test(
      path,
    ) &&
    !/credentials?|secrets?|private[-_.]?key|access[-_.]?token|\.min\.[cm]?js$/i.test(path)
  );
}

function variants(primary: string, specifier: string): string[] {
  if (
    specifier.length > 1024 ||
    /[\\?#:\p{Cc}\p{Cf}]/u.test(specifier) ||
    !/^(?:\.{1,2}\/)+[^/]/.test(specifier) ||
    !safePath(specifier.replace(/^(?:\.{1,2}\/)+/, ''))
  )
    return [];
  const target = posix.join(posix.dirname(primary), specifier);
  if (!safePath(target) || target.endsWith('/')) return [];
  const candidates = extensions.some((ext) => target.endsWith(ext))
    ? [target]
    : extensions.flatMap((ext) => [target + ext, posix.join(target, 'index' + ext)]);
  return candidates.filter(safePath);
}

// Use exactly the same candidate sets for discovery and excerpt generation.
// Otherwise a fifth import could resolve against the changed files alone,
// missing another valid (unchanged) sibling with a different extension.
function directImports(sf: ts.SourceFile) {
  const imports: { clause: ts.ImportClause; candidates: string[] }[] = [];
  const groups = new Set<string>();
  let limited = false,
    inspected = 0;
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const specifier = stmt.moduleSpecifier.text;
    if (!specifier.startsWith('.')) continue;
    if (++inspected > 32) {
      limited = true;
      break;
    }
    const clause = stmt.importClause;
    const candidates = variants(sf.fileName, specifier);
    const key = candidates.join('\0');
    if (
      !clause ||
      (!clause.name &&
        (!clause.namedBindings ||
          !ts.isNamedImports(clause.namedBindings) ||
          !clause.namedBindings.elements.length)) ||
      !candidates.length ||
      candidates.includes(sf.fileName) ||
      (!groups.has(key) && groups.size >= maxCandidates)
    ) {
      limited = true;
      continue;
    }
    groups.add(key);
    imports.push({ clause, candidates });
  }
  return { imports, limited };
}

// Local hints for a bounded tracked-file lookup. Return complete variant sets
// so a caller never chooses one of several possible extensions by accident.
export function relatedCandidates(snapshot: Snapshot, file: string): string[] {
  try {
    const matches = snapshot.files.filter((s) => s.path === file);
    if (
      !safePath(file) ||
      matches.length !== 1 ||
      snapshot.excluded.some((e) => e.path === file || e.path === '*')
    )
      return [];
    const result = new Set<string>();
    redact(file, matches[0].after, (sf) => {
      for (const { candidates } of directImports(sf).imports) {
        for (const path of candidates) result.add(path);
      }
    });
    return [...result];
  } catch {
    return [];
  }
}

// Syntactic association only. Never run a module loader or read a tsconfig.
function resolveCaptured(paths: string[], candidates: string[]) {
  const folded = new Set(candidates.map((p) => p.toLowerCase()));
  const matches = paths.filter((p) => folded.has(p.toLowerCase()));
  if (matches.length !== 1 || !candidates.includes(matches[0])) return;
  return matches[0];
}

export function importsOf(sf: ts.SourceFile, snapshot: Snapshot, report: Report): Links {
  const paths = [
    ...snapshot.files.map((s) => s.path),
    ...report.excluded.map((e) => e.path),
    ...snapshot.excluded.map((e) => e.path),
  ];
  const files = new Map<string, Binding[]>();
  const direct = directImports(sf);
  let limited = direct.limited;
  for (const { clause, candidates } of direct.imports) {
    const path = resolveCaptured(paths, candidates);
    if (!path) {
      limited = true;
      continue;
    }
    const bindings = files.get(path) ?? [];
    function add(name: ts.Identifier, imported: string) {
      const local = name.text;
      if (
        bindings.some((b) => b.imported === imported) ||
        identifier(local) !== local ||
        identifier(imported) !== imported ||
        bindings.length >= maxBindings
      ) {
        limited = true;
        return;
      }
      bindings.push({ imported, local, line: sf.getLineAndCharacterOfPosition(name.getStart(sf)).line + 1 });
    }
    if (clause.name) add(clause.name, 'default');
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) {
        if (bindings.length >= maxBindings) {
          limited = true;
          break;
        }
        if (element.propertyName && !ts.isIdentifier(element.propertyName)) {
          limited = true;
          continue;
        }
        add(element.name, element.propertyName?.text ?? element.name.text);
      }
    } else if (clause.namedBindings) limited = true;
    if (bindings.length) files.set(path, bindings);
  }
  return { files, limited };
}

// Isolate directly exported declarations. Skip overloads, barrel exports,
// destructuring and lines shared with neighboring top-level statements.
function exportSpans(sf: ts.SourceFile) {
  const spans = new Map<string, Span | undefined>();
  const line = (offset: number) => sf.getLineAndCharacterOfPosition(offset).line + 1;
  for (const [i, s] of sf.statements.entries()) {
    if (!ts.canHaveModifiers(s)) continue;
    const modifiers = ts.getModifiers(s);
    if (!modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    let name: string | undefined;
    if (
      ts.isFunctionDeclaration(s) ||
      ts.isClassDeclaration(s) ||
      ts.isTypeAliasDeclaration(s) ||
      ts.isInterfaceDeclaration(s) ||
      ts.isEnumDeclaration(s)
    ) {
      name = modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : s.name?.text;
    } else if (ts.isVariableStatement(s) && s.declarationList.declarations.length === 1) {
      const target = s.declarationList.declarations[0].name;
      if (ts.isIdentifier(target)) name = target.text;
    }
    if (!name) continue;
    const start = line(s.getStart(sf)),
      end = line(s.end);
    const prev = sf.statements[i - 1],
      next = sf.statements[i + 1];
    const ambiguous =
      spans.has(name) || (prev && line(prev.end) === start) || (next && line(next.getStart(sf)) === end);
    spans.set(name, ambiguous ? undefined : { start, end });
  }
  return spans;
}

export function collectRelated(
  links: Links,
  primary: Redacted,
  load: (path: string, inspect: (sf: ts.SourceFile) => void) => Redacted,
) {
  const excerpts: Excerpt[] = [],
    paths: string[] = [];
  let limited = links.limited;
  for (const [path, bindings] of links.files) {
    if (excerpts.length >= maxRelated) {
      limited = true;
      break;
    }
    let spans: ReturnType<typeof exportSpans> = new Map();
    let source: Redacted;
    try {
      source = load(path, (sf) => {
        spans = exportSpans(sf);
      });
    } catch {
      // An unsafe dependency never discloses its path, syntax or rejection reason.
      limited = true;
      continue;
    }
    const excerpt: Excerpt = { id: 'R' + (excerpts.length + 1), bindings: [], rows: [] };
    const size = () => Buffer.byteLength(JSON.stringify(excerpt));
    for (const binding of bindings) {
      const span = spans.get(binding.imported);
      const importLine = primary.code.get(binding.line);
      if (!span || !importLine || importLine.endsWith(' …') || !importLine.includes(binding.local)) {
        limited = true;
        continue;
      }
      const previous = excerpt.rows.length;
      excerpt.bindings.push(binding);
      for (const [line, code] of source.code) {
        if (line < span.start || line > span.end) continue;
        excerpt.rows.push([line, code]);
        if (excerpt.rows.length > maxRows || size() > maxBytes) {
          limited = true;
          excerpt.rows.pop();
          break;
        }
      }
      if (excerpt.rows.length === previous) {
        limited = true;
        excerpt.bindings.pop();
      }
    }
    if (!excerpt.rows.length) continue;
    excerpt.rows.sort((a, b) => a[0] - b[0]);
    limited ||= source.truncated || source.code.size > excerpt.rows.length;
    paths.push(path);
    excerpts.push(excerpt);
  }
  return { excerpts, paths, limited };
}
