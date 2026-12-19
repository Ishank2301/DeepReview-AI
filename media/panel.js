(() => {
  'use strict';
  const host = acquireVsCodeApi();
  const root = document.getElementById('root');
  let state,
    search = '',
    activityQuery = '',
    severity = 'all',
    pageSize = 50;
  const expanded = new Set();
  const send = (action, id) => host.postMessage({ action, id });
  const el = (tag, cls = '', text = '') => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };
  const group = (cls, ...children) => {
    const n = el('div', cls);
    n.append(...children.filter(Boolean));
    return n;
  };
  function btn(label, action, style = '', id) {
    const n = el('button', style, label);
    n.type = 'button';
    n.addEventListener('click', () => (typeof action === 'function' ? action() : send(action, id)));
    return n;
  }
  function field(label, value, update) {
    const n = el('input');
    n.type = 'search';
    n.placeholder = label;
    n.value = value;
    n.setAttribute('aria-label', label);
    n.addEventListener('input', () => update(n.value));
    return n;
  }
  function summary(title, detail) {
    return group('note', el('strong', '', title), el('p', 'muted', detail));
  }
  const line = (t) => el('p', 'muted', t);
  function receiptView(r) {
    const success = r.status === 'passed';
    const card = group(
      'validation ' + r.status,
      el(
        'strong',
        '',
        success
          ? 'Field contract verified'
          : r.status === 'failed'
            ? 'Validation failed'
            : 'Patch unverified',
      ),
      line(r.reason),
      group(
        'two',
        group('result', el('small', 'eyebrow', 'Before'), el('strong', '', r.before)),
        group('result', el('small', 'eyebrow', 'Proposed'), el('strong', '', r.after)),
      ),
      line(r.cases + ' synthetic cases · QuickJS WebAssembly'),
    );
    const more = el('details');
    more.append(el('summary', '', 'Validation details'));
    for (const check of r.checks) more.append(line(check));
    for (const [key, value] of [
      ['Snapshot', r.snapshotDigest],
      ['Candidate', r.patchDigest],
      ['Runtime', r.environmentDigest],
    ]) {
      if (value) more.append(el('small', 'eyebrow', key), el('code', '', value));
    }
    card.append(
      more,
      line('Only the selected field mapping was checked. Application behavior remains unverified.'),
    );
    return card;
  }
  // Derive this view from the exact outgoing bytes. Never render source as HTML.
  function excerpts(body, paths = []) {
    const message = JSON.parse(body).messages.find((m) => m.role === 'user');
    const data = JSON.parse(message.content);
    const block = el('div', 'payload');
    for (const [name, rows] of [
      ['Before', data.before],
      ['Current', data.after],
    ]) {
      if (!rows.length) continue;
      const pre = el('pre', '', rows.map(([n, code]) => n + '  ' + code).join('\n'));
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', name + ' excerpt');
      block.append(el('strong', '', name), pre);
    }
    for (const c of data.contracts)
      block.append(line(c.function + ' · Public fields · ' + c.expectedKeys.join(', ')));
    for (const h of data.staticHints) block.append(line('Line ' + h.line + ' · ' + h.rule));
    (data.related ?? []).forEach((m, i) => {
      const pre = el('pre', '', m.rows.map(([n, code]) => n + '  ' + code).join('\n'));
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', m.id + ' excerpt');
      block.append(
        el('strong', '', m.id + ' · Imported code'),
        el('span', 'path', paths[i]),
        line(m.bindings.map((b) => b.local + ' ← ' + b.imported + ' · import line ' + b.line).join(' / ')),
        pre,
      );
    });
    return block;
  }
  function enhanced() {
    const extra = state.extra;
    if (!extra || state.stale) return;
    const section = el('section', 'local-ai');
    if (extra.task) {
      const live = el('strong', '', extra.task + '…');
      live.setAttribute('role', 'status');
      section.append(group('between', live, btn('Cancel', 'cancelTask', 'link')));
    } else if (extra.plan) {
      const p = extra.plan;
      const exact = el('details', 'payload');
      const body = el('pre', '', p.body);
      body.tabIndex = 0;
      exact.append(el('summary', '', 'Exact request body'), body);
      section.append(
        el('span', 'eyebrow', 'Before sharing · Local only'),
        el('h2', '', p.model),
        el('span', 'path', p.file),
        line(p.lines + ' current lines · ' + (p.truncated ? 'Context limited' : 'Selected context')),
        line(
          'Review the identifiers and syntax below. Approval is for this request only and expires in four minutes.',
        ),
        line(1 + (p.relatedFiles?.length ?? 0) + ' file(s) · Paths shown here stay local.'),
        excerpts(p.body, p.relatedFiles),
        exact,
        group(
          'row',
          btn('Review with Ollama', 'sendAI', 'primary', p.token),
          btn('Discard', 'cancelTask', 'link'),
        ),
      );
    } else {
      const a = extra.advisory;
      section.append(
        group(
          'between',
          el('strong', '', 'Local AI review'),
          btn(a ? 'Review again' : 'Preview request', 'ai', 'link'),
        ),
      );
      if (!a)
        section.append(
          line('Preview request uses one file. Inspect every excerpt before sending it to Ollama.'),
        );
      else {
        section.append(
          el('span', 'path', a.file + ' · ' + a.model),
          line('Advisory only. Line references were checked. Verify each interpretation independently.'),
        );
        if (a.truncated) section.append(line('Only part of the change fit the context budget.'));
        if (a.relatedFiles?.length) section.append(line('Imported context · ' + a.relatedFiles.join(', ')));
        if (!a.suggestions.length)
          section.append(line('The model returned no suggestions for this context.'));
        a.suggestions.forEach((s, i) =>
          section.append(
            group(
              'suggestion',
              el('strong', '', s.title),
              el('p', '', s.detail),
              el('code', 'citation', s.evidence),
              line(s.remediation),
              btn('Inspect line ' + s.line, 'aiLine', 'link', String(i)),
            ),
          ),
        );
      }
    }
    if (!extra.task && !extra.plan && state.mode !== 'sample')
      section.append(
        btn('Preview with imports', 'related', 'link'),
        line('Includes up to two direct imports. Only primary lines can be cited.'),
      );
    root.append(section);
  }
  function dependencySummary(a) {
    const titles = {
      'not-loaded': 'Known advisories unscanned',
      checked: 'Local OSV records checked',
      partial: 'Partial advisory coverage',
      unavailable: 'Advisory check unavailable',
    };
    const box = group('local-ai', el('span', 'eyebrow', 'Offline · npm'), el('h2', '', titles[a.status]));
    if (a.status === 'checked' || a.status === 'partial') {
      box.append(
        line(a.matches + ' matches · ' + a.packages + ' pinned entries · ' + a.records + ' npm records'),
        line('Newest record update · ' + a.modified.slice(0, 10)),
        el('span', 'path', 'Catalog ' + a.digest.slice(0, 12)),
        line('Only supplied records were checked. Confirm each match and its impact.'),
      );
    } else
      box.append(
        line(
          'Source, lockfile and script checks run locally. Choose a trusted OSV JSON file to check known advisories.',
        ),
      );
    box.append(btn('Choose OSV file…', 'osv', 'link'));
    root.append(box);
  }
  function issue(f) {
    const box = el('details', 'finding ' + f.severity);
    const title = el('summary');
    const status = f.status === 'unknown' ? 'Newness unknown' : f.status;
    title.append(
      group('row', el('span', 'tag ' + f.severity, f.severity), el('small', 'muted', status)),
      el('strong', 'issue', f.title),
      el('span', 'path', f.path + ' · ' + f.line + ':' + f.column),
    );
    box.append(
      title,
      el('p', '', f.detail),
      el('small', 'eyebrow', 'Evidence · ' + f.confidence + ' confidence'),
      line(f.evidence),
      el('small', 'eyebrow', 'Next step'),
      el('p', '', f.remediation),
      el('code', '', f.rule),
    );
    const actions = group(
      'row actions',
      btn('Open line', 'open', '', f.id),
      btn('Draft prompt', 'guide', '', f.id),
    );
    const receipt = state.extra?.receipts.find((r) => r.findingId === f.id);
    if (f.fixable) {
      actions.append(btn('Preview fix', 'preview', '', f.id));
      if (!state.extra?.task)
        actions.append(
          btn(receipt ? 'Validate again' : 'Validate in isolation', 'validate', 'primary', f.id),
        );
    }
    if (!state.stale) box.append(actions);
    if (receipt && !state.stale) {
      const card = receiptView(receipt);
      if (receipt.status === 'passed') {
        if (state.mode === 'sample' || state.mode === 'staged') {
          card.append(line('Read-only review. Use a saved working file to apply a fix.'));
        } else if (state.report.excluded.length) {
          card.append(line('Incomplete coverage. Review the active file before applying a fix.'));
        } else if (!state.repair?.task && !state.extra?.task) {
          card.append(
            line('Save the file and turn Auto Save off. Inspect the diff before confirming.'),
            btn('Review and apply', 'apply', 'primary wide', f.id),
          );
        }
      }
      box.append(card);
    }
    box.open = expanded.has(f.id) || !!receipt;
    box.ontoggle = () => {
      if (box.isConnected) box.open ? expanded.add(f.id) : expanded.delete(f.id);
    };
    return box;
  }
  function repairStatus() {
    const status = state.repair;
    if (!status) return;
    if (status.task) {
      const live = el('p', '', status.task + '…');
      live.setAttribute('role', 'status');
      root.append(live);
      return;
    }
    const r = status.last;
    if (!r) return;
    const changed = r.result === 'changed';
    const title = changed
      ? 'File changed · undo unavailable'
      : r.saved
        ? 'Saved text matches the fix'
        : 'Applied in editor';
    const card = group(
      'validation ' + r.result,
      el('strong', '', title),
      el('span', 'path', r.path),
      line(
        changed
          ? 'Compare both versions with the current text. Resolve any differences manually.'
          : r.result === 'passed'
            ? 'Recheck passed. The extra field is gone and other findings are unchanged.'
            : 'Recheck incomplete. Inspect the edit or undo it.',
      ),
    );
    card.setAttribute('role', 'status');
    if (!changed)
      card.append(
        line(r.saved ? 'The saved file matches the candidate.' : 'DeepReview did not save the file.'),
      );
    card.append(el('small', 'eyebrow', 'Candidate · ' + r.digest.slice(0, 12)));
    card.append(
      group(
        'row actions',
        changed ? btn('Original vs current', 'compareOriginal') : btn('Undo fix', 'undo', 'primary'),
        changed ? btn('Proposed vs current', 'compareProposed') : null,
        btn(changed ? 'Dismiss' : 'Dismiss and forget undo', 'forgetRepair', 'link'),
      ),
    );
    root.append(card);
  }
  function review() {
    const r = state.report;
    const controls = group(
      'section',
      btn(state.busy ? 'Reviewing…' : 'Review working changes', 'review', 'primary wide'),
      group('two', btn('Staged', 'staged'), btn('Active file', 'file')),
      btn('Review npm dependencies', 'dependencies', 'wide'),
    );
    controls.querySelectorAll('button').forEach((b) => (b.disabled = state.busy || !!state.repair?.task));
    if (state.busy) controls.append(btn('Cancel review', 'clear', 'link'));
    root.append(controls);
    repairStatus();
    if (state.stale && state.repair?.last) {
      root.append(line('The earlier review is out of date. Run a new review for current findings.'));
      return;
    }
    if (!r && !state.busy) {
      root.append(
        group(
          'section intro',
          el('h2', '', 'Check a change before you commit.'),
          line(
            'Review tracked JS and TS changes against HEAD, including unsaved editor text. Use Active file for an untracked file.',
          ),
          btn('Explore a sample review →', 'sample', 'link'),
        ),
      );
    }
    if (r) {
      const mode = {
        changes: 'Working changes',
        file: 'Active file',
        staged: 'Staged snapshot',
        dependencies: 'npm dependencies',
        sample: 'Sample · fictional data',
      }[state.mode];
      const count = r.findings.length;
      root.append(
        group(
          'section',
          group('between', el('span', 'eyebrow', mode), btn('Clear', 'clear', 'link')),
          el(
            'h2',
            '',
            count +
              ' finding' +
              (count === 1 ? '' : 's') +
              ' · ' +
              state.count +
              ' file' +
              (state.count === 1 ? '' : 's'),
          ),
          el('span', 'path', 'Snapshot ' + r.digest.slice(0, 12)),
        ),
      );
      if (state.stale)
        root.append(
          summary('Review out of date', 'A source changed. Run the review again before opening a finding.'),
        );
      if (r.excluded.length || state.unknown)
        root.append(
          summary(
            'Limited coverage',
            r.excluded.length +
              ' exclusions · ' +
              state.unknown +
              ' unknown baselines. Expand Coverage for details.',
          ),
        );
      if (!state.count)
        root.append(
          line('No matching files in this selection. Check exclusions, or review the active file.'),
        );
      else if (!count) root.append(line('No findings from the completed checks. Other risks may remain.'));
      if (r.advisories && !state.stale) dependencySummary(r.advisories);
      if (state.count && state.mode !== 'dependencies') enhanced();
      if (count) {
        const results = el('section');
        const show = () => {
          const findings = r.findings.filter(
            (f) =>
              severity === 'all' ||
              (severity === 'new' && f.status === 'introduced') ||
              f.severity === severity,
          );
          results.replaceChildren(...findings.map(issue));
          if (!findings.length) results.append(line('No matching findings.'));
        };
        const options = el('select');
        options.setAttribute('aria-label', 'Filter findings');
        for (const [value, label] of [
          ['all', 'All findings'],
          ['new', 'Introduced only'],
          ['high', 'High impact'],
          ['medium', 'Medium impact'],
          ['low', 'Low impact'],
        ]) {
          const op = el('option', '', label);
          op.value = value;
          options.append(op);
        }
        options.value = severity;
        options.onchange = () => {
          severity = options.value;
          show();
        };
        show();
        root.append(options, results);
      }
      const scope = el('details', 'coverage');
      scope.append(
        el('summary', '', 'Coverage · ' + r.excluded.length + ' exclusions'),
        line('Configured checks · ' + (r.checks.join(', ') || 'None')),
      );
      for (const x of r.excluded) scope.append(line(x.path + ' · ' + x.reason));
      root.append(scope);
    }
    if (r && state.mode === 'dependencies') {
      root.append(line('Only root npm files are reviewed. No packages are installed or sent to a model.'));
      return;
    }
    const rules = el('details', 'coverage');
    rules.append(
      el('summary', '', 'Public field contracts · ' + state.contracts.length),
      line(
        'Define the exact keys a top-level function should return. Contracts are approved here, never loaded from repository code.',
      ),
    );
    for (const c of state.contracts)
      rules.append(line(c.path + ' / ' + c.functionName + ' → ' + c.allowed.join(', ')));
    rules.append(btn('Set for active file', 'contract', 'link'));
    if (state.contracts.length) rules.append(btn('Remove contract', 'removeContract', 'link'));
    root.append(
      rules,
      line(
        'Static review runs locally. Validated fixes require your approval. DeepReview never saves files or runs project scripts.',
      ),
    );
  }
  function activity() {
    const a = state.activity;
    root.append(
      group(
        'section',
        el('h2', '', a.recording ? 'Tracking · partial coverage' : 'Agent activity'),
        line(
          a.recording
            ? 'Tool hooks only. Missing events, approvals and process results remain unknown. Stop ends recording and leaves the CLI open.'
            : 'Track one new Claude Code session or open a minimized DeepReview JSONL file. No transcript scraping.',
        ),
        a.recording
          ? btn('Stop tracking', 'stop', 'primary wide')
          : btn('Start tracked session', 'start', 'primary wide'),
        !a.recording && btn('Import minimized JSONL', 'import', 'link'),
      ),
    );
    if (!a.total) {
      root.append(
        line(
          a.recording
            ? 'Waiting for the first tool event. Hook compatibility has not been established.'
            : 'No activity loaded. Code review works independently.',
        ),
      );
      return;
    }
    root.append(
      group(
        'section',
        el(
          'span',
          'eyebrow',
          { sample: 'Sample data', observer: 'Provider reports', import: 'Imported · unverified' }[a.source] +
            ' · ' +
            a.total,
        ),
        el('h2', '', 'Session summary'),
        ...a.summary.split(' • ').map((text) => {
          const split = text.indexOf(' [');
          if (split < 0) return line(text);
          const row = line(text.slice(0, split) + ' ');
          for (const id of text.slice(split + 2, -1).split(', ')) {
            if (id === '…') continue;
            row.append(
              btn(
                id,
                () => {
                  activityQuery = id;
                  root.querySelector('input').value = id;
                  refresh();
                  list.scrollIntoView({ block: 'nearest' });
                },
                'link',
              ),
            );
          }
          return row;
        }),
      ),
    );
    if (!a.recording)
      root.append(
        group(
          'row',
          a.source !== 'sample' && btn('Save locally', 'save'),
          btn('Export', 'export'),
          btn('Clear', 'forget'),
        ),
      );
    const list = el('section');
    function refresh() {
      const filtered = a.events
        .filter((e) =>
          [e.label, e.kind, e.time].join(' ').toLowerCase().includes(activityQuery.toLowerCase()),
        )
        .reverse();
      list.replaceChildren();
      for (const e of filtered.slice(0, pageSize)) {
        const parts = e.label.split(' · ');
        list.append(
          group(
            'event',
            el('small', 'path', e.time.slice(0, 19).replace('T', ' ') + ' · ' + e.phase),
            el('p', '', parts.slice(1).join(' · ')),
            el('small', 'muted', parts[0]),
          ),
        );
      }
      if (filtered.length > pageSize)
        list.append(
          btn(
            'Load 50 more',
            () => {
              pageSize += 50;
              refresh();
            },
            'link',
          ),
        );
      if (!filtered.length) list.append(line('No matching events.'));
    }
    refresh();
    root.append(
      field('Filter events or permissions', activityQuery, (q) => {
        activityQuery = q;
        pageSize = 50;
        refresh();
      }),
      list,
    );
  }
  function library() {
    const a = state.activity;
    root.append(
      group(
        'section',
        el('h2', '', 'Session library'),
        line(
          'Saved on this device · 30 days · ' +
            a.entries.length +
            ' of 50 sessions. Expiry is checked on access.',
        ),
      ),
    );
    if (a.unreadable)
      root.append(
        summary('Unreadable records', a.unreadable + ' saved sessions could not be authenticated.'),
      );
    const list = el('section');
    function refresh() {
      list.replaceChildren();
      for (const entry of a.entries) {
        const date = new Date(entry.at).toLocaleString();
        if (![date, entry.summary, entry.source].join(' ').toLowerCase().includes(search.toLowerCase()))
          continue;
        list.append(
          group(
            'finding',
            el('strong', '', date),
            line(entry.source + ' · ' + entry.count + ' events'),
            line(entry.summary.slice(0, 220) + (entry.summary.length > 220 ? '…' : '')),
            group(
              'row',
              btn('View', 'openSession', '', entry.id),
              btn('Delete', 'deleteSession', 'link', entry.id),
            ),
          ),
        );
      }
      if (!list.children.length)
        list.append(
          line(search ? 'No sessions match.' : 'Save a stopped or imported timeline from Activity.'),
        );
    }
    refresh();
    root.append(
      field('Search saved summaries', search, (q) => {
        search = q;
        refresh();
      }),
      list,
      btn('Refresh library', 'history', 'link'),
    );
    const backup = btn('Back up', 'backup'),
      restore = btn('Restore', 'restore');
    backup.disabled = restore.disabled = !!a.transferring;
    root.append(
      group(
        'section',
        el('h2', '', 'Encrypted backup'),
        line(
          'Restore saved sessions in this workspace with the original VS Code key. Delete backup files separately.',
        ),
        group('two', backup, restore),
        btn('Preview local diagnostics', 'diagnostics', 'link'),
      ),
    );
  }
  window.addEventListener('message', (e) => {
    if (!e.data?.tab) return;
    const previous = state?.tab,
      focused = document.activeElement;
    const query = focused?.tagName === 'INPUT' ? focused : null,
      cursor = query?.selectionStart;
    state = e.data;
    root.replaceChildren();
    const nav = el('nav');
    for (const [label, action, tab] of [
      ['Review', 'reviewTab', 'review'],
      ['Activity', 'activityTab', 'activity'],
      ['Library', 'history', 'library'],
    ]) {
      const t = btn(label, action, tab === state.tab ? 'active' : '');
      if (tab === state.tab) t.setAttribute('aria-current', 'page');
      nav.append(t);
    }
    root.append(
      nav,
      group(
        'between top',
        el('span', 'eyebrow', 'DeepReview  /  Local'),
        btn(state.activity.recording ? '● Tracking' : 'Tracking off', 'activityTab', 'link'),
      ),
    );
    if (state.problem) root.append(summary('Action unavailable', state.problem));
    ({ review, activity, library })[state.tab]();
    if (previous !== state.tab) window.scrollTo(0, 0);
    else if (query) {
      const n = root.querySelector('input');
      n?.focus({ preventScroll: true });
      n?.setSelectionRange(cursor, cursor);
    }
  });
  send('ready');
})();
