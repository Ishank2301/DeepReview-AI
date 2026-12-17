import { createHmac, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { ActivityEvent } from './events';

export const HOOK_NAMES = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionDenied',
  'InstructionsLoaded',
] as const;
export const HOOK_LIMIT = 1024 * 1024;

export function mac(secret: Buffer, value: string): string {
  return createHmac('sha256', secret).update(value).digest('hex');
}
export function endpoint(secret: Buffer, keyPath: string): string {
  return process.platform === 'win32'
    ? '\\\\.\\pipe\\deepreview-' + mac(secret, 'pipe').slice(0, 40)
    : join(dirname(keyPath), 'events.sock');
}
export function opaque(secret: Buffer, kind: string, value = ''): string {
  return (
    kind +
    mac(secret, kind + ':' + value)
      .slice(0, 16)
      .toUpperCase()
  );
}
type Raw = Record<string, unknown>;
function record(x: unknown): Raw {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Raw) : {};
}
function field(x: unknown): string {
  return typeof x === 'string' && x.length <= 8192 && !x.includes('\0') ? x : '';
}

function category(path: string): ActivityEvent['target'] {
  if (!path) return 'unknown';
  const p = path.toLowerCase().replace(/\\/g, '/');
  const file = p.slice(p.lastIndexOf('/') + 1);
  if (
    /(^|\/)(\.env($|\.)|\.ssh\/|\.aws\/|\.gnupg\/|\.npmrc|\.netrc|id_(?:rsa|ed25519))|secret|credential|password|token|\.(?:pfx|pem|p12|key)$/.test(
      p,
    )
  )
    return 'sensitive';
  if (/^(?:claude|agents|copilot-instructions)\.md$/.test(file) || p.includes('/.claude/rules/'))
    return 'instructions';
  if (
    /^(?:package(?:-lock)?\.json|(?:yarn|poetry|cargo)\.lock|pnpm-lock\.yaml|requirements\.txt|pyproject\.toml|go\.(?:mod|sum))$/.test(
      file,
    )
  )
    return 'dependency';
  if (/(?:^|\/)(?:tests?|__tests__|spec)\/|[.\/](?:spec|test)[._]|\/test_/.test(p)) return 'tests';
  if (/\.(?:md|mdx|rst|txt|pdf|docx?|rtf)$/.test(file)) return 'docs';
  if (/\.(?:jsonc?|ini|toml|ya?ml|xml|conf)$|\.config\./.test(file)) return 'configuration';
  if (/\.(?:[cm]?[jt]sx?|py|go|rs|java|c|cpp|h|cs|php|rb|swift|kt|sql|html|css)$/.test(file)) return 'source';
  return 'other';
}

// Only classify obvious single commands. Never evaluate or retain arguments.
function commandFamily(input: unknown): ActivityEvent['command_family'] {
  const text = field(input).trim();
  if (!text || /[|;&\r\n$<>]|\x60/.test(text)) return 'other';
  if (
    /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|node\s+--test|(?:python3?\s+-m\s+)?pytest|vitest|jest|go\s+test|cargo\s+test)(?:\s|$)/i.test(
      text,
    )
  )
    return 'test';
  if (/^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build|tsc|make)(?:\s|$)/i.test(text)) return 'build';
  if (/^git(?:\.exe)?(?:\s|$)/i.test(text)) return 'git';
  if (/^(?:npm|yarn|pnpm|bun|pip|pip3)(?:\s|$)/i.test(text)) return 'package';
  return 'other';
}

export function gap(secret: Buffer, session = ''): ActivityEvent {
  return {
    v: 1,
    id: 'E' + randomBytes(8).toString('hex').toUpperCase(),
    workspace: opaque(secret, 'W'),
    session: opaque(secret, 'S', session),
    launch: opaque(secret, 'L'),
    actor: 'LOCAL',
    source: 'collector',
    received_at: new Date().toISOString(),
    source_at: null,
    seq: null,
    call: null,
    kind: 'gap',
    action: 'capture',
    phase: 'unknown',
    target: 'unknown',
    alias: null,
    command_family: null,
    decision_source: null,
    quality: 'observed',
    exit_code: null,
    duration_ms: null,
  };
}

/** One-way privacy boundary. No input keys or free text cross into the resulting record. */
export function normalizeHook(raw: unknown, secret: Buffer): ActivityEvent {
  const r = record(raw);
  const session = field(r.session_id);
  const name = field(r.hook_event_name);
  const e = gap(secret, session);
  if (!session || !HOOK_NAMES.some((n) => n === name)) return e;
  const instructions = name === 'InstructionsLoaded';
  const request = name === 'PermissionRequest';
  const denial = name === 'PermissionDenied';
  const tool = field(r.tool_name);
  const call = field(r.tool_use_id);
  if (!instructions && (!tool || (!request && !call))) return e;
  const input = record(r.tool_input);
  e.actor = opaque(secret, 'A', field(r.agent_id));
  e.source = 'claude.hook';
  e.quality = 'reported';
  e.kind = request || denial ? 'permission' : 'tool';
  e.call = request || instructions ? null : opaque(secret, 'C', call);
  if (instructions) e.action = 'instructions';
  else if (tool === 'Read') e.action = 'read';
  else if (tool === 'Edit' || tool === 'MultiEdit') e.action = 'edit';
  else if (tool === 'Write') e.action = 'write';
  else if (tool === 'Bash' || tool === 'PowerShell') e.action = 'shell';
  else e.action = tool.startsWith('mcp__') ? 'mcp' : 'other';
  if (e.action === 'shell') {
    e.command_family = commandFamily(input.command);
    if (e.command_family === 'test') e.target = 'tests';
  } else if (['instructions', 'read', 'write', 'edit'].includes(e.action)) {
    const path = field(instructions ? r.file_path : input.file_path);
    e.target = category(path);
    if (instructions && e.target !== 'sensitive') e.target = 'instructions';
    if (path && e.target !== 'sensitive') e.alias = opaque(secret, 'F', path);
  }
  if (request)
    e.phase = 'requested'; // No call ID, even if an untrusted payload supplies one.
  else if (denial) {
    e.phase = 'rejected';
    e.decision_source = 'auto';
  } else if (instructions) e.phase = 'completed';
  else if (name === 'PreToolUse') e.phase = 'proposed';
  else {
    const result = record(r.tool_response);
    if (typeof r.duration_ms === 'number' && Number.isSafeInteger(r.duration_ms) && r.duration_ms >= 0)
      e.duration_ms = r.duration_ms;
    if (r.is_interrupt === true || result.interrupted === true) e.phase = 'interrupted';
    else if (name === 'PostToolUseFailure' || result.isError === true) e.phase = 'failed';
    else if (
      e.action === 'shell' &&
      (input.run_in_background ||
        result.backgroundTaskId ||
        result.backgroundShellId ||
        result.background_task_id ||
        result.isAsync)
    )
      e.phase = 'started';
    else e.phase = 'completed';
    const exit = result.exit_code ?? result.exitCode;
    if (
      e.action === 'shell' &&
      e.phase !== 'started' &&
      typeof exit === 'number' &&
      Number.isSafeInteger(exit)
    ) {
      e.exit_code = exit;
      if (exit !== 0 && e.phase === 'completed') e.phase = 'failed';
    }
  }
  // Retries of a keyed hook get the same local event ID. Unkeyed prompts stay separate.
  if (e.call) e.id = opaque(secret, 'E', JSON.stringify([e.session, e.actor, e.call, name]));
  return e;
}
