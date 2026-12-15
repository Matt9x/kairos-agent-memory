import { readReplay, replayCode } from './replay.mjs';
import { session } from './playback.mjs';
import { createRankView, rankCopy, relevanceCopy } from './rank-view.mjs';

const copy = {
  en: {
    rank: rankCopy.en, relevance: relevanceCopy.en,
    replay: 'Replay code', hint: 'Append to .html to replay. Share only this code, not the file path.',
    subtitle: 'Memory walkthrough', language: '中文', restart: 'Reset',
    title: 'What reaches the ', accent: 'agent?',
    sources: 'Current sources', memories: 'Stored memories', context: 'Agent context',
    eligible: 'Included', blocked: 'Withheld', reference: 'ref', progress: 'Walkthrough progress',
    inspect: 'Inspect the trace', scenarios: 'Choose a scenario', revoked: 'Revoked',
    explainer: 'The candidate order stays fixed. Each step checks both IDs against live sources. Below: the run so far, then the current input and output.',
    port: {
      label: 'Service port',
      lead: 'Change the service port. See which of two saved notes still belongs in the prompt.',
      scope: 'Synthetic notes. Runs locally. Checks references, not truth.',
      steps: [
        ['Confirmed', 'Both references match.', 'Both memories are confirmed, and each still cites the current guide.', 'Change port to 8080'],
        ['Source changed', 'Port 3000 is already blocked.', 'The guide is now v2. The stored memory still says confirmed, but it cites v1.', 'Reconcile sources'],
        ['Reconciled', 'The original reference stays intact.', 'Reconciliation marks the note for review. It does not rewrite the v1 reference.', 'Refresh from v2'],
        ['Refreshed', 'Updated, not yet approved.', 'The note now cites v2 and says 8080. Check the new value before confirming it.', 'Confirm port 8080'],
        ['Reconfirmed', 'The new port is in.', 'Confirmation restores the revised note. The test instructions stayed available throughout.', 'Run again'],
      ],
    },
    approval: {
      label: 'Deployment',
      lead: 'A deployment note needs two sources. What if just one is revoked?',
      scope: 'Synthetic notes. This checks memory only. No deployment is authorized or run.',
      steps: [
        ['Confirmed', 'Both sources are required.', 'The guide and approval support deployment. Tests use a separate guide.', 'Revoke approval'],
        ['Revoked', 'One revoked source blocks the note.', 'Approval v1 was revoked. The guide is valid and the note still says confirmed.', 'Reconcile sources'],
        ['Reconciled', 'The note still cites approval v1.', 'Reconciliation flags the note for review. Its original references stay intact.', 'Load approval v2'],
        ['New approval', 'New evidence, old reference.', 'Approval v2 is available. The stored note still points to v1, so it stays out.', 'Refresh references'],
        ['Refreshed', 'The new references need review.', 'The note now cites guide v1 and approval v2. Check both before confirming the memory.', 'Confirm memory'],
        ['Reconfirmed', 'The guidance is back in context.', 'Tests stayed in context throughout. No deployment ran.', 'Run again'],
      ],
    },
  },
  zh: {
    rank: rankCopy.zh, relevance: relevanceCopy.zh,
    replay: '回放码', hint: '在 .html 后加上短码即可重放。只分享短码，别附上文件路径。',
    subtitle: '记忆演示', language: 'English', restart: '重置',
    title: '智能体能读到', accent: '什么？',
    sources: '当前来源', memories: '已存记忆', context: '智能体上下文',
    eligible: '已纳入', blocked: '已拦截', reference: '引用', progress: '演示进度',
    inspect: '查看运行记录', scenarios: '选择场景', revoked: '已撤销',
    explainer: '候选顺序固定。每一步，Kairos 都会用当前来源核验这两个 ID。下方列出本次演示的历史和当前步骤的输入输出。',
    port: {
      label: '服务端口',
      lead: '改一下服务端口，看看两条已确认的记忆，哪一条还会进入提示词。',
      scope: '本地运行，数据为合成示例。核验来源引用，不判断内容真伪。',
      steps: [
        ['已确认', '两条记忆的引用都与来源一致。', '端口与测试说明都已确认，引用的也是当前版本。', '将端口改为 8080'],
        ['来源变更', '旧端口已被拦截。', '服务指南已更新到 v2。记忆仍标为已确认，但它引用的是 v1。', '核对来源'],
        ['已核对', '原始引用仍指向 v1。', '核对后，这条记忆转为待复核。系统保留了原有引用。', '按 v2 更新记忆'],
        ['已更新', '内容已更新，等待你确认。', '记忆已改成 8080，引用也更新到了 v2。请核对后再确认。', '确认端口 8080'],
        ['再次确认', '新端口进入上下文。', '确认后，新端口才进入提示词。测试说明始终可用。', '再试一次'],
      ],
    },
    approval: {
      label: '部署审批',
      lead: '部署说明依赖两个来源。撤销一个会怎样？',
      scope: '本地合成示例。这里只核验记忆，不授权或执行部署。',
      steps: [
        ['已确认', '指南和审批，缺一不可。', '测试说明有独立来源，不依赖审批。', '撤销审批'],
        ['已撤销', '撤销审批，部署说明立即被拦截。', '指南仍有效，记忆也仍标为已确认。', '核对来源'],
        ['已核对', '记忆仍引用原来的审批 v1。', '部署说明转为待复核，原始引用都保留。', '载入审批 v2'],
        ['新审批', '新审批不会自动替换旧引用。', '审批 v2 已生效，记忆仍引用 v1。', '更新引用'],
        ['已更新', '请复核两条引用。', '核对指南 v1 和审批 v2 后，再确认记忆。', '确认记忆'],
        ['再次确认', '部署说明重新进入上下文。', '测试说明全程可用。这里没有执行部署。', '再试一次'],
      ],
    },
  },
};

const get = id => document.getElementById(id);
const put = (id, value) => { get(id).textContent = value; };
function append(parent, tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  parent.append(node);
  return node;
}

// Two threads: changing the service guide does not disturb the test guide.
function drawThreads() {
  const group = get('threads');
  for (let i = 0; i <= 20; i++) {
    const path = document.createElementNS(group.namespaceURI, 'path');
    const y = 15 + i * 4.3;
    path.setAttribute('d', `M3 ${y} C95 ${y - 54} 100 ${154 - i * 6} 171 ${84 - i * 3} S234 ${-12 + i * 6} 272 ${24 + i * 3.6}`);
    group.append(path);
  }
}

let locale = navigator.language.startsWith('zh') ? 'zh' : 'en';
let scenario = 'port';
const isRanked = () => scenario === 'rank' || scenario === 'relevance';
const runs = new Map();
const rankView = createRankView({ get, put, append, render });

// These labels describe observed references only. The inclusion decision is
// always the one returned by filterEligibleClaimIds, even for a confirmed note.
function references(claim, c) {
  if (claim.sources.length === 1) return `${c.reference} ${claim.sources[0].sourceVersion}`;
  return claim.sources.map(ref => `${ref.sourceId}@${ref.sourceVersion}`).join(' + ');
}

function renderBoard(c, frame, first) {
  const { snapshot, eligible, rankedIds, context } = frame;
  for (const id of ['sources', 'memories', 'context']) get(id).replaceChildren();
  for (const source of snapshot.sources) {
    const original = first.snapshot.sources.find(item => item.id === source.id);
    const revised = original.sourceVersion !== source.sourceVersion;
    const row = append(get('sources'), 'li', '', revised ? 'revised' : '');
    const top = append(row, 'div', '', 'metadata');
    append(top, 'code', source.id);
    if (source.invalidatedAt) {
      row.classList.add('revoked', 'outdated');
      append(top, 'span', c.revoked, 'reason');
    }
    append(top, 'code', source.sourceVersion, 'version');
    append(row, 'p', source.content).lang = 'en';
  }
  for (const id of rankedIds) {
    const claim = snapshot.claims.find(item => item.id === id);
    const included = eligible.includes(id);
    const row = append(get('memories'), 'li', '', included ? 'included' : 'blocked');
    const outdated = claim.sources.some(ref => {
      const source = snapshot.sources.find(item => item.id === ref.sourceId);
      return !source || source.invalidatedAt || ref.sourceVersion !== source.sourceVersion;
    });
    if (outdated) row.classList.add('outdated');
    const top = append(row, 'div', '', 'metadata');
    append(top, 'code', id);
    append(top, 'span', included ? c.eligible : c.blocked, 'decision');
    append(row, 'p', claim.statement).lang = 'en';
    if (claim.sources.length > 1) {
      append(row, 'code', claim.status, 'status');
      append(row, 'code', references(claim, c), 'refs');
    } else {
      append(row, 'code', `${claim.status} · ${references(claim, c)}`, 'status');
    }
  }
  for (const statement of context) append(get('context'), 'li', statement);

  const withheld = rankedIds.filter(id => !eligible.includes(id));
  const outcome = withheld.length ? c.blocked : c.eligible;
  put('verdict', `${outcome}: ${(withheld.length ? withheld : eligible).join(', ')}`);
}

function render() {
  const c = copy[locale];
  const story = c[scenario];
  document.documentElement.lang = locale === 'zh' ? 'zh-Hans' : 'en';
  document.documentElement.dataset.scenario = scenario;
  document.title = `Kairos · ${c.subtitle} · ${story.label}`;
  const fields = {
    subtitle: c.subtitle, title: c.title, accent: c.accent, lead: story.lead,
    language: c.language, 'restart-label': c.restart,
    'source-title': c.sources, 'memory-title': c.memories, 'context-title': c.context,
    'replay-label': c.replay, 'replay-hint': c.hint,
    inspect: c.inspect, explainer: c.explainer, scope: story.scope,
  };
  for (const [id, value] of Object.entries(fields)) put(id, value);
  get('scenarios').setAttribute('aria-label', c.scenarios);
  for (const button of get('scenarios').children) {
    button.textContent = c[button.id].label;
    button.setAttribute('aria-pressed', String(scenario === button.id));
  }
  get('language').lang = locale === 'zh' ? 'en' : 'zh-Hans';

  const ranked = isRanked();
  for (const id of ['steps', 'source-panel', 'memory-panel', 'history']) get(id).hidden = ranked;
  for (const id of ['rank-controls', 'rank-panel']) get(id).hidden = !ranked;
  get('empty-result').hidden = true;
  get('manual').hidden = true;
  get('context').hidden = false;
  put('origin', ranked ? 'Kairos / ranked-recall.mjs' : 'Kairos / project-memory.mjs');
  const position = ranked ? rankView.position(scenario) : { step: runs.get(scenario).frames.length };
  put('replay-code', replayCode(scenario, position));
  if (ranked) return rankView.paint(locale, scenario);

  const { frames } = runs.get(scenario);
  const index = frames.length - 1;
  const frame = frames[index];
  const { context, rankedIds } = frame;
  const [label, headline, explanation, action] = story.steps[index];
  put('advance-label', action);
  put('headline', headline);
  put('explanation', explanation);
  put('count', `${context.length} / ${rankedIds.length}`);
  put('trace', JSON.stringify(frame, null, 2));
  get('advance-icon').setAttribute('href', index === story.steps.length - 1 ? '#reset-icon' : '#arrow-icon');

  get('steps').replaceChildren();
  get('steps').setAttribute('aria-label', c.progress);
  story.steps.forEach(([name], i) => {
    const item = append(get('steps'), 'li', '', i < index ? 'done' : '');
    if (i === index) item.setAttribute('aria-current', 'step');
    append(item, 'span', String(i + 1).padStart(2, '0'), 'number');
    append(item, 'span', name, 'step-label');
  });
  renderBoard(c, frame, frames[0]);

  get('history').replaceChildren();
  for (const [i, record] of frames.entries()) {
    const row = append(get('history'), 'li', '');
    append(row, 'span', story.steps[i][0]);
    const primary = record.snapshot.claims.find(claim => claim.id === rankedIds[0]);
    append(row, 'code', `${primary.statement} · ${references(primary, c)} · ${primary.status}`);
    append(row, 'span', record.eligible.includes(primary.id) ? c.eligible : c.blocked);
  }
  put('announcement', `${story.label}. ${index + 1}/${story.steps.length}. ${label}. ${headline} ${explanation} ${c.context}: ${context.join(' ')}`);
}

function advance() {
  if (isRanked()) return rankView.advance();
  const run = runs.get(scenario);
  const { value, done } = run.iterator.next();
  if (done) return restart();
  run.frames.push(value);
  render();
}
function restart() {
  if (isRanked()) return rankView.restart();
  startRun(1);
  render();
}
for (const button of get('scenarios').children) {
  button.addEventListener('click', () => {
    scenario = button.id;
    if (isRanked() || runs.has(scenario)) render();
    else restart();
  });
}
get('advance').addEventListener('click', advance);
get('restart').addEventListener('click', restart);
get('language').addEventListener('click', () => {
  locale = locale === 'en' ? 'zh' : 'en';
  render();
});
function startRun(step) {
  const iterator = session(scenario);
  const frames = Array.from({ length: step }, () => iterator.next().value);
  runs.set(scenario, { iterator, frames });
}

// A fragment selects a starting frame, never a serialized snapshot. Replay
// the original generator to preserve history and the very next transition.
function openReplay() {
  const target = readReplay(location.hash);
  scenario = target.scenario;
  runs.clear();
  rankView.restore(target);
  if (!isRanked()) startRun(target.step);
  render();
}

drawThreads();
window.addEventListener('hashchange', openReplay);
openReplay();
