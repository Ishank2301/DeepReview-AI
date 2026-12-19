// Synthetic regression pairs. Statements are parsed only. No fixture runs, reads
// the workspace or contacts a service. § marks an independently expected location.
import type { Finding, Policy, Source } from '../contracts';

export type Pair = {
  name: string;
  rule: string;
  severity: Finding['severity'];
  policy: Policy;
  before: Source['before'];
  changed: string;
  control: string;
};

export function fixtures(): Pair[] {
  const pairs: Pair[] = [];
  function group(rule: string, severity: Finding['severity']) {
    return (
      name: string,
      changed: string,
      control: string,
      before: string | null = null,
      policy: Policy = { contracts: [] },
    ) => {
      pairs.push({ name, rule, severity, changed, control, before, policy });
    };
  }
  const log = group('privacy.sensitive-log', 'high');
  const logs = [
    ['signin', 'log', 'password', 'userId'],
    ['profile', 'warn', 'session.token', 'session.id'],
    ['proxy', 'error', 'headers["authorization"]', 'headers["accept"]'],
    ['retry', 'info', '{ accessToken }', '{ attempts }'],
    ['shipping', 'debug', '{ auth: config.api_key }', '{ mode: config.region }'],
    ['billing', 'trace', '"client " + clientSecret', '"client " + clientName'],
    ['browser', 'dir', 'document.cookie', 'document.title'],
    ['cache', 'warn', '"expired", refreshToken', '"expired", cacheId'],
    ['client', 'debug', '`value=${authToken}`', '`value=${authType}`'],
    ['automation', 'log', '{ job: { token } }', '{ job: { id } }'],
    ['connect', 'error', 'prefix + user.password + suffix', 'prefix + user.name + suffix'],
    ['batch', 'info', 'id, "job", { note: opts["secret"] }', 'id, "job", { note: "private" }'],
    ['settings', 'dir', '{ key: privateKey, kind }', '{ key: "[redacted]", kind }'],
  ];
  for (const [name, method, risky, safe] of logs) {
    const before = 'export function audit() {\n  console.log("started");\n}';
    const wrap = (arg: string, marker: string) =>
      before.replace('console.log("started")', marker + 'console.' + method + '(' + arg + ')');
    log(name, wrap(risky, '§'), wrap(safe, ''), before);
  }

  const secret = group('privacy.credential-literal', 'high');
  const marker = '"BENIGN_FIXTURE_VALUE"';
  for (const [name, syntax, safe] of [
    ['config', 'export const §apiKey = ', 'readKey()'],
    ['oauth', 'export const options = { §client_secret: ', '"placeholder-only"'],
    ['cookie', 'class State { readonly §cookie = ', 'session.cookie'],
    ['store', 'let §db_password: string = ', '"replace-me"'],
    ['agent', 'const client = { §"access-token": ', 'process.env.ACCESS_TOKEN'],
    ['service', 'function defaults(){ const §serviceToken = ', '"your_token"'],
    ['app', 'const nested = { app: { §secretKey: ', '"dummy-key"'],
    ['transport', 'const headers = { §Authorization: ', 'getHeader()'],
    ['queue', 'class Job { static §private_key: string = ', '"<injected>"'],
    ['remote', 'export let §bearerToken = ', '"xxxxxx..."'],
    ['routing', 'const clients = [{ §sessionToken: ', '"changeme"'],
    ['storage', 'const owner = 1, §adminPasswd = ', 'loadPassword(owner)'],
  ]) {
    const close = '}'.repeat(syntax.split('{').length - 1) + (syntax.includes('[') ? ']' : '');
    secret(name, syntax + marker + close, syntax.replace('§', '') + safe + close);
  }

  const tls = group('security.tls-verification', 'high');
  for (const [name, imports, call] of [
    ['fetch', 'import { get } from "node:https"', 'get(endpoint, { §rejectUnauthorized: false })'],
    ['orders', 'import * as https from "https"', 'https.request({ host, §rejectUnauthorized: false })'],
    ['adapter', 'import { Agent as Client } from "https"', 'new Client({ §rejectUnauthorized: false })'],
    ['socket', 'import tls from "node:tls"', 'tls.connect(port, host, { §rejectUnauthorized: false })'],
    [
      'request',
      'const { request: send } = require("https")',
      'send({ ...opts, §rejectUnauthorized: false })',
    ],
    ['downloads', 'const https = require("node:https")', 'https["get"]({ §"rejectUnauthorized": false })'],
    ['stream', 'import tls = require("tls")', 'tls.connect({ §rejectUnauthorized: false })'],
    [
      'pool',
      'const Agent = require("node:https").Agent',
      'new Agent({ keepAlive: true, §rejectUnauthorized: false })',
    ],
    ['network', 'import { connect } from "tls"', 'connect(port, { rejectUnauthorized: §false as const })'],
    ['node', '', '§process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"'],
    ['env', 'import proc from "node:process"', '§proc.env["NODE_TLS_REJECT_UNAUTHORIZED"] = 0'],
    ['worker', 'const envHost = require("process")', '§envHost.env.NODE_TLS_REJECT_UNAUTHORIZED = 0'],
  ]) {
    const base = imports + ';\n';
    tls(name, base + call, base + call.replace('§', '').replace('false', 'true').replace('0', '1'), base);
  }

  const fields = group('privacy.public-fields', 'high');
  for (const [name, shape] of [
    ['member', 'export function view(u) { return { id: u.id, §notes: u.notes }; }'],
    ['card', 'const view = ({ id, email }) => ({ §email, id })'],
    ['author', 'const view = function(row){ return { id: row.id, §staffId: row.staff }; }'],
    ['post', 'function view(id, drafts){ return { id, §drafts }; }'],
    ['catalog', 'export const view = p => ({ id: p.code, §"cost": p.price })'],
    [
      'cart',
      'export function view(item){\n  return {\n    id: item.id,\n    §supplier: item.supplier,\n  };\n}',
    ],
    ['ticket', 'const view = t => ({ §internal: t.body, id: t.publicId })'],
    ['file', 'function view(doc){ return ({ id: doc.key, §absolutePath: doc.path }); }'],
    ['report', 'const view = (id: string, raw: string) => ({ id, §raw })'],
    ['invoice', 'export const view = bill => ({id: bill.id, §address: bill.account.address})'],
    ['inventory', 'function view(id, warehouse){return {§warehouse, id,}}'],
    ['listing', 'const view = item => { return {id: item.id, §owner: item.getOwner()}; }'],
    ['payment', 'function view(tx){ return { id: tx.id, §meta: { reference: tx.ref } }; }'],
  ]) {
    fields(name, shape, 'export const view = ({id}) => ({id});', 'export function view(id){return {id}}', {
      contracts: [{ path: name + '.ts', functionName: 'view', allowed: ['id'] }],
    });
  }

  const html = group('security.dynamic-html', 'medium');
  html('title', '§label.innerHTML = title', 'label.textContent = title');
  html('tile', '§panel.outerHTML = content', 'panel.outerHTML = "<article/>"');
  const code = group('security.dynamic-code', 'medium');
  code('parser', 'const parsed = §eval(text)', 'const parsed = JSON.parse(text)');
  code('compile', 'const run = §new Function(body)', 'const run = table[key]');
  const shell = group('security.dynamic-shell', 'medium');
  shell(
    'export',
    'import { exec } from "child_process"; §exec(cmd)',
    'import { exec } from "child_process"; exec("preview")',
  );
  shell(
    'print',
    'const {spawn} = require("child_process"); §spawn("print", args, {shell:true})',
    'const {spawn} = require("child_process"); spawn("print", args, {shell:false})',
  );
  const nan = group('correctness.nan-comparison', 'medium');
  nan('score', 'if (§score === NaN) reset()', 'if (Number.isNaN(score)) reset()');
  nan('amount', 'const valid = §NaN != amount', 'const valid = !Number.isNaN(amount)');
  const condition = group('correctness.condition-assignment', 'medium');
  condition('loop', 'while (§enabled = true) break', 'while (enabled === true) break');
  condition('filter', 'if (§row.live = flag) keep(row)', 'if (row.live === flag) keep(row)');
  const asyncLoop = group('correctness.async-foreach', 'medium');
  asyncLoop('save', '§rows.forEach(async row => { await save(row) })', 'await Promise.all(rows.map(save))');
  asyncLoop(
    'sync',
    '§items.forEach(async function(i){await sync(i)})',
    'for (const i of items) await sync(i)',
  );
  return pairs;
}
