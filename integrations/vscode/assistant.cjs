'use strict';
// The caller obtains user consent before calling propose. No startup, polling,
// cloud model, tool invocation, evaluation or file mutation is performed here.
const http = require('node:http');
const net = require('node:net');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');

const weights = new Map([
  ['qwen2.5-coder:7b', 'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364'],
  ['qwen3:4b-instruct-2507-q8_0', 'aa7252f68dda4d25dfffa65b3760af6d2c3231a140c0060c78d444686d98a374'],
]);
const reserved = new Set(('False None True and as assert async await break class continue def del elif else except ' +
  'finally for from global if import in is lambda nonlocal not or pass raise return try while with yield __debug__').split(' '));
const identifier = s => typeof s === 'string' && /^[A-Za-z_]\w{0,127}$/.test(s) && !reserved.has(s);
const unique = items => new Set(items).size === items.length;
const simple = s => typeof s === 'string' && s.length <= 2048 && !/[\x00-\x1f\x7f]/.test(s) && !!s.trim();
const localName = (s, expected) => s === expected || s === 'registry.ollama.ai/library/' + expected;
const LOOPBACK = '127.0.0.1';

class Declined extends Error {}
function requireThat(value, reason) {
  if (!value) throw new Declined(reason);
}

// Use an explicit, per-request agent with a direct IPv4 socket. No env proxy,
// redirects, caller-selected URL, DNS lookup or reused socket.
function exchange(port, body, signal) {
  return new Promise((resolve, reject) => {
    const agent = new http.Agent({ keepAlive: false });
    agent.createConnection = () => net.createConnection({ host: LOOPBACK, port, family: 4 });
    const limit = body ? 128 * 1024 : 1024 * 1024;
    let request;
    let settled = false;
    const timer = setTimeout(() => finish('TIMEOUT'), body ? 120000 : 5000);
    const abort = () => finish('CANCELLED');
    const failed = () => finish('LOCAL_SERVICE_ERROR');
    function finish(reason, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (reason) request?.destroy();
      agent.destroy();
      if (reason) reject(new Declined(reason));
      else resolve(value);
    }
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      request = http.request({
        protocol: 'http:', hostname: LOOPBACK, port, agent,
        method: body ? 'POST' : 'GET', path: body ? '/api/chat' : '/api/tags',
        headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
      }, response => {
        response.on('error', failed);
        response.on('aborted', failed);
        if (response.statusCode !== 200) return finish('LOCAL_HTTP_ERROR');
        if (Number(response.headers['content-length']) > limit) return finish('RESPONSE_LIMIT');
        const chunks = [];
        let size = 0;
        response.on('data', chunk => {
          if (settled) return;
          size += chunk.length;
          if (size > limit) return finish('RESPONSE_LIMIT');
          chunks.push(chunk);
        });
        response.on('end', () => {
          if (settled) return;
          try { finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch { finish('MALFORMED_RESPONSE'); }
        });
      });
      request.on('error', failed);
      request.end(body);
    } catch { failed(); }
  });
}

// The inspector emits this narrow grammar, with no actual default values,
// type annotations or arbitrary Python fragments.
function declaration(text) {
  requireThat(simple(text) && /^api\([a-zA-Z_0-9., /*=]*\)$/.test(text), 'BAD_SIGNATURE');
  const fields = [];
  const pieces = text.slice(4, -1).trim();
  let slash = false, star = false, bareStar = false, kwOnly = 0, optional = false;
  for (const part of pieces ? pieces.split(',').map(s => s.trim()) : []) {
    requireThat(fields.at(-1)?.kind !== 'kwargs', 'BAD_SIGNATURE');
    if (part === '/') {
      requireThat(!slash && !star && fields.length, 'BAD_SIGNATURE');
      slash = true;
      for (const p of fields) p.kind = 'pos';
      continue;
    }
    if (part === '*') {
      requireThat(!star, 'BAD_SIGNATURE');
      star = bareStar = true;
      continue;
    }
    const match = /^(\*{0,2})([A-Za-z_]\w*)(=\.\.\.)?$/.exec(part);
    requireThat(match && identifier(match[2]), 'BAD_SIGNATURE');
    const [, prefix, name, defaultValue] = match;
    if (prefix) {
      requireThat(!defaultValue && (prefix === '**' || !star), 'BAD_SIGNATURE');
      fields.push({ name, kind: prefix === '**' ? 'kwargs' : 'args', required: false });
      star = true;
    } else {
      requireThat(star || !optional || defaultValue, 'BAD_SIGNATURE');
      if (star) kwOnly++;
      if (defaultValue) optional = true;
      fields.push({ name, kind: star ? 'kw' : 'both', required: !defaultValue });
    }
  }
  requireThat((!bareStar || kwOnly) && fields.length <= 256 && unique(fields.map(p => p.name)), 'BAD_SIGNATURE');
  return fields;
}

function parseCall(text, variables, names = ['api']) {
  requireThat(typeof text === 'string' && text.length <= 2048 && !/[\r\n\0]/.test(text), 'INVALID_CALL');
  const match = /^([A-Za-z_]\w*)[ \t]*\(([a-zA-Z_0-9,= \t]*)\)$/.exec(text.trim());
  requireThat(match && names.includes(match[1]), 'INVALID_CALL');
  const parts = match[2].trim() ? match[2].split(',').map(p => p.trim()) : [];
  if (parts.at(-1) === '') parts.pop();
  const values = [], keywords = [];
  for (const part of parts) {
    const pair = part.split('=').map(s => s.trim());
    requireThat(pair.length <= 2 && pair.every(identifier), 'INVALID_CALL');
    if (pair.length === 2) keywords.push(pair[0]);
    else requireThat(!keywords.length, 'INVALID_CALL');
    values.push(pair.at(-1));
  }
  requireThat(unique(values) && unique(keywords), 'INVALID_CALL');
  if (variables) requireThat(values.length === variables.length && variables.every(v => values.includes(v)), 'WRONG_VARIABLES');
  return { code: 'api(' + parts.join(', ') + ')', values, keywords };
}

function renderMapping(fields, variables, answer) {
  requireThat(Object.keys(answer).length === variables.length && variables.every(v => Object.hasOwn(answer, v)), 'INVALID_MAP');
  const values = new Map(variables.map(v => [answer[v], v]));
  const slots = fields.filter(f => f.kind !== 'kwargs');
  requireThat(values.size === variables.length && [...values.keys()].every(k => slots.some(f => f.name === k)), 'INVALID_MAP');
  requireThat(slots.every(f => !f.required || values.has(f.name)), 'MISSING_PARAMETER');
  // A named vararg destination represents exactly one surplus positional
  // value. No missing positional may be filled using a guessed default.
  const usesArgs = slots.some(f => f.kind === 'args' && values.has(f.name));
  const args = [];
  let gap = false;
  for (const f of slots) {
    if (!values.has(f.name)) {
      if (f.kind === 'pos' || f.kind === 'both') gap = true;
      continue;
    }
    if (f.kind === 'pos' || usesArgs && (f.kind === 'both' || f.kind === 'args')) {
      requireThat(!gap, 'POSITIONAL_GAP');
      args.push(values.get(f.name));
    } else args.push(f.name + '=' + values.get(f.name));
  }
  return parseCall('api(' + args.join(', ') + ')', variables).code;
}

function prepare(task, packet, format) {
  requireThat(['eligible', 'current', 'changed'].includes(packet?.status) && !packet.paused &&
    packet.authorized !== false, 'NO_EVIDENCE');
  requireThat(simple(task?.request) && simple(task.symbol) && task.symbol.split('.').every(identifier) &&
    ['repeat', 'adapt'].includes(task.intent), 'INVALID_TASK');
  const { repo = 'workspace', targetVersion = 'current' } = task;
  requireThat(simple(repo) && simple(targetVersion), 'INVALID_TASK');
  const variables = Array.isArray(task.variables) ? [...task.variables] : null;
  requireThat(variables && variables.length <= 64 && unique(variables) &&
    variables.every(v => identifier(v) && v !== 'api'), 'INVALID_TASK');
  if (task.key !== undefined && packet.key !== undefined) requireThat(packet.key === task.key, 'WRONG_KEY');
  for (const source of [packet.sourceId, packet.evidence?.sourceId]) {
    if (source !== undefined) requireThat(typeof source === 'string' && source.endsWith('#' + task.symbol), 'WRONG_SOURCE');
  }
  let example, reuse = false;
  if (packet.status === 'eligible') {
    const names = ['api', task.symbol.split('.').at(-1)];
    if (task.symbol.endsWith('.__init__')) names.push(task.symbol.split('.')[0]);
    const prior = parseCall(packet.example, null, names);
    example = prior.code;
    reuse = task.intent === 'repeat' && prior.values.length === variables.length &&
      variables.every(v => prior.values.includes(v));
  } else requireThat(packet.example === undefined, 'UNEXPECTED_EXAMPLE');

  const signature = packet.evidence?.signature;
  const fields = signature !== undefined ? declaration(signature) : null;
  requireThat(fields || (format === 'call' && example), 'NO_SIGNATURE');
  const actions = reuse ? ['reuse', 'write'] : ['write'];
  let system, schema;
  if (format === 'map') {
    const formal = fields.filter(f => f.kind !== 'kwargs').map(f => f.name);
    requireThat(formal.length >= variables.length, 'UNSUPPORTED_SIGNATURE');
    system = 'Match each local variable to a distinct formal parameter of the CURRENT Python callable api. ' +
      'Return only the JSON object mapping variable names to formal names. A prior example may concern a different task. ' +
      'Use it only when relevant. The goal is explicit argument binding only.';
    schema = { type: 'object', properties: Object.fromEntries(variables.map(v => [v, { type: 'string', enum: formal }])),
      required: variables, additionalProperties: false };
  } else {
    system = 'Write a Python adapter. The callable is already bound to the variable api. Use every supplied local variable ' +
      'exactly once, with no constants, receiver, attributes, expressions, unpacking, imports or Markdown. ' +
      'The goal is explicit argument binding only. A prior example can be for a different request. ' +
      'For action write, code must be one call starting with api(, such as api(x, limit=y) for inputs x and y. ' +
      'When reuse is available and you want the previous call unchanged, choose reuse with empty code. Return JSON only.';
    schema = { type: 'object', properties: { action: { type: 'string', enum: actions }, code: { type: 'string' } },
      required: ['action', 'code'], additionalProperties: false };
  }
  const lines = ['Target: ' + repo + ' release ' + targetVersion + ', callable ' + task.symbol + '.',
    'Request: ' + task.request, 'Local variables: ' + variables.join(', ')];
  if (example) lines.push('Previous example: ' + example);
  if (signature) lines.push('Current declaration (optional defaults abbreviated): ' + signature);
  if (format === 'call') lines.push('Available actions: ' + actions.join(', ') + '.');
  const user = lines.join('\n');
  requireThat(Buffer.byteLength(user) <= 6500 && Buffer.byteLength(JSON.stringify(schema)) <= 65536, 'TASK_LIMIT');
  return { system, user, schema, fields, variables, example, actions };
}

function decode(content, format, ctx) {
  requireThat(typeof content === 'string' && content.length <= 8192, 'INVALID_JSON');
  let result;
  try { result = JSON.parse(content); } catch { throw new Declined('INVALID_JSON'); }
  requireThat(result && typeof result === 'object' && !Array.isArray(result) &&
    Object.values(result).every(v => typeof v === 'string'), 'INVALID_JSON');
  // Only a flat string-to-string object is legal. Reject duplicate keys,
  // including keys written with different JSON escapes.
  requireThat((content.match(/"(?:[^"\\]|\\.)*"\s*:/g) || []).length === Object.keys(result).length, 'INVALID_JSON');
  if (format === 'map') return { action: 'map', code: renderMapping(ctx.fields, ctx.variables, result) };
  requireThat(Object.keys(result).length === 2 && Object.hasOwn(result, 'code') &&
    Object.hasOwn(result, 'action') && ctx.actions.includes(result.action), 'INVALID_ACTION');
  if (result.action === 'reuse') {
    requireThat(result.code.trim() === '', 'INVALID_ACTION');
    return { action: 'reuse', code: ctx.example };
  }
  return { action: 'write', code: parseCall(result.code, ctx.variables).code };
}

async function propose(options = {}) {
  const outcome = { code: null, action: 'abstain', inputTokens: 0, outputTokens: 0, modelMs: 0, requestHash: '' };
  let started;
  try {
    const { model, seed, format, port, task, packet, signal } = options;
    requireThat(options.authorized === true && !options.paused && !task?.paused && task?.authorized !== false, 'NOT_AUTHORIZED');
    requireThat(!signal?.aborted, 'CANCELLED');
    requireThat(Number.isInteger(port) && port > 0 && port <= 65535 && weights.has(model) &&
      Number.isSafeInteger(seed) && seed >= 0 && seed <= 2147483647 && ['call','map'].includes(format), 'INVALID_OPTIONS');
    const ctx = prepare(task, packet, format);
    const body = JSON.stringify({ model, stream: false, format: ctx.schema, keep_alive: '3m',
      messages: [{ role: 'system', content: ctx.system }, { role: 'user', content: ctx.user }],
      options: { temperature: 0.2, seed, num_predict: 112, num_ctx: 4096, num_gpu: 99, num_thread: 4 } });
    const tags = await exchange(port, null, signal);
    const entries = Array.isArray(tags?.models) ? tags.models.filter(m => localName(m?.name, model)) : [];
    const record = entries[0];
    requireThat(entries.length === 1 && !record.remote_model && !record.remote_host && typeof record.digest === 'string' &&
      record.digest.toLowerCase().replace(/^sha256:/, '') === weights.get(model), 'MODEL_NOT_VERIFIED');
    requireThat(!signal?.aborted, 'CANCELLED');
    // The model listing can take seconds. Recheck after this await, before sending the payload.
    if (options.beforeSend) requireThat(await options.beforeSend(), 'CONTEXT_CHANGED');
    requireThat(!signal?.aborted, 'CANCELLED');
    outcome.requestHash = createHash('sha256').update(body).digest('hex');
    started = performance.now();
    const response = await exchange(port, body, signal);
    const validIn = Number.isSafeInteger(response?.prompt_eval_count) && response.prompt_eval_count > 0;
    const validOut = Number.isSafeInteger(response?.eval_count) && response.eval_count >= 0;
    if (validIn) outcome.inputTokens = response.prompt_eval_count;
    if (validOut) outcome.outputTokens = response.eval_count;
    outcome.action = 'invalid';
    requireThat(localName(response?.model, model), 'MODEL_MISMATCH');
    requireThat(validIn && validOut, 'BAD_USAGE');
    requireThat(!signal?.aborted, 'CANCELLED');
    requireThat(response.done === true && response.done_reason === 'stop' &&
      outcome.inputTokens + outcome.outputTokens < 4096 && outcome.outputTokens <= 112, 'INCOMPLETE');
    Object.assign(outcome, decode(response.message?.content, format, ctx));
  } catch (error) {
    outcome.reason = error instanceof Declined ? error.message : 'LOCAL_SERVICE_ERROR';
    if (outcome.reason === 'CANCELLED') outcome.action = 'abstain';
  } finally {
    if (started !== undefined) outcome.modelMs = Math.round((performance.now() - started) * 1000) / 1000;
  }
  return outcome;
}
// All inputs must be used exactly once and omitted defaults stay omitted.
// With one variable and one mandatory slot there is only one supported map.
// Do not infer intent from an example, optional slots or variadic arguments.
function singleRequired(task,packet) {
  if (task?.paused || task?.authorized===false || task?.variables?.length!==1) return;
  const {variables,fields}=prepare(task,packet,'map');
  const required=fields.filter(f=>f.required);
  if (required.length!==1 || fields.some(f=>f.kind==='args' || f.kind==='kwargs')) return;
  const code=renderMapping(fields,variables,{[variables[0]]:required[0].name});
  return {action:'local_map',code,inputTokens:0,outputTokens:0,requestHash:'',modelMs:0};
}
module.exports = { propose, singleRequired, parseCall, declaration, identifier };
