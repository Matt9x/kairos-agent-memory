// All nine outcomes are captured in Node. The browser selects one, never
// runs a writer, reads another file, or decides which notes are allowed.
const copy = {
  en: {
    subtitle: 'Checkpoint lab', mode: 'Synthetic replay', language: '中文',
    title: 'Intact file.', accent: 'Stale memory?',
    lead: 'The guide switched ports: 3000 → 8080. Keep the file, lower the minimum to 41.',
    when: 'When did the writer stop?', partial: 'Half written', before: 'Ready to swap', after: 'Swapped',
    disk: 'Committed file', pending: 'Pending file', active: n => 'View ' + n, moved: 'Moved into place',
    events: {
      partial: 'Only part of the new file was written. The old file is intact.',
      'before-rename': 'The new file is complete. Reads still open the old one.',
      'after-rename': 'The new file replaced the old one. The port note still cites the previous guide.',
    },
    minimum: 'Host’s independent minimum', absent: 'No signal',
    hint: 'The host sets this outside the file.',
    'view-label': 'Saved view', 'floor-label': 'Host minimum', 'context-label': 'Agent context',
    unknown: ['Freshness unknown', 'No independent minimum is available. Hold the entire read, even if the file is complete.'],
    below_floor: ['The file is too old', 'The host requires at least 42. View 41 is intact, but neither note can be used.'],
    weak: ['Old port included', 'View 41 meets the weaker minimum. It still says 3000. A minimum is only as useful as the host’s information.'],
    current: ['Only Vitest passes', 'View 42 meets the minimum. The port note still cites guide v1, so it stays under review.'],
    held: 'Read withheld', inspect: 'Check the evidence and replay locally',
    observed: 'Where this result came from', reproduce: 'From the repo root · Node.js 22+',
    joined: 'A stopped writer left these bytes. The read matches a fresh-process observation with the same file hash and host signal.',
    extra: 'A stopped writer left these bytes. Minimum 41 is a separate read with the same checker, outside the six process comparisons.',
    scope: 'The host labels these two snapshots 41 and 42. The guide has its own version. The minimum covers both notes.',
    warning: 'The commands run synthetic local examples. The first and third stop only the demo’s own writer processes.',
    boundary: 'Offline replay of fixed examples. No live reads or writes. This covers process stops, not power loss or concurrent writers.',
  },
  zh: {
    subtitle: '恢复实验', mode: '合成案例回放', language: 'English',
    title: '文件完好，', accent: '记忆却过时了？',
    lead: '指南已把端口从 3000 改为 8080。保持文件不动，试着把读取下限从 42 调到 41。',
    when: '写入在哪一步中断？', partial: '写到一半', before: '完整未替换', after: '已替换',
    disk: '已提交的文件', pending: '待替换文件', active: n => '第 ' + n + ' 代', moved: '已移入正式位置',
    events: {
      partial: '新文件只写了一部分，旧文件仍然完整。',
      'before-rename': '新文件已写完，还没替换旧文件。读取时仍会打开第 41 代。',
      'after-rename': '新文件已替换旧文件，但端口记忆引用的仍是旧版指南。',
    },
    minimum: '宿主独立确认的最低代次', absent: '无信号',
    hint: '宿主提供下限，依据来自文件之外。',
    'view-label': '恢复的代次', 'floor-label': '读取下限', 'context-label': '进入智能体上下文',
    unknown: ['新鲜度未知', '缺少独立下限。即使文件完整，也暂不读取其中的任何记忆。'],
    below_floor: ['拦截旧快照', '宿主要求至少第 42 代。恢复出的第 41 代虽然完整，两条记忆都暂不采用。'],
    weak: ['旧端口又被采用', '下限只有 41，旧快照也能通过。它给出的端口仍是 3000。'],
    current: ['只保留 Vitest', '第 42 代达到下限。端口记忆仍引用 v1 指南，需复核；独立的测试指令可用。'],
    held: '整次读取已暂停', inspect: '查看证据与本地复现命令',
    observed: '证据来源', reproduce: '在仓库根目录运行 · Node.js 22+',
    joined: '写进程中断后取得文件，再用文件摘要与下限信号匹配独立读进程的结果。',
    extra: '写进程中断后取得文件。下限 41 是用同一读取器补做的对照，不在原来的六次跨进程读取中。',
    scope: '宿主把两份合成快照标为 41、42 代，与指南的 v1、v2 分开计算。下限适用于整份快照。',
    warning: '命令运行本地合成示例。第一条和第三条只会中断演示自身创建的写进程。',
    boundary: '离线回放固定案例，页面不实时读写文件。实验仅覆盖单个写进程中断，未测试断电或并发写入。',
  },
};
const get = id => document.getElementById(id);
const put = (id, text) => { get(id).textContent = text; };
const selected = name => document.querySelector('input[name="' + name + '"]:checked').value;
let lang = navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';

function paint() {
  const c = copy[lang];
  document.documentElement.lang = lang === 'zh' ? 'zh-Hans' : 'en';
  document.title = 'Kairos · ' + c.subtitle;
  get('language').lang = lang === 'zh' ? 'en' : 'zh-Hans';
  for (const [key, value] of Object.entries(c)) {
    if (typeof value === 'string' && get(key)) put(key, value);
  }
  const frame = replay.frames.find(row => row.stop === selected('stop'));
  const value = selected('floor');
  const row = frame.reads.find(read => read.minimum === (value === 'missing' ? null : Number(value)));
  const { generation, minimum, items } = row;
  const result = row.freshness === 'floor_met'
    ? (items.some(item => item.id === 'port') ? 'weak' : 'current') : row.freshness;
  document.body.dataset.result = result;
  const [decision, reason] = c[result];
  put('active', c.active(generation));
  put('size', frame.pendingBytes ? frame.pendingBytes + ' / ' + replay.pendingSize + ' B' : c.moved);
  get('progress').hidden = !frame.pendingBytes;
  get('progress').max = replay.pendingSize;
  get('progress').value = frame.pendingBytes;
  put('write-explanation', c.events[frame.stop]);
  put('view', generation);
  put('relation', minimum === null ? '· · ·' : generation < minimum ? '<' : generation === minimum ? '=' : '>');
  put('floor', minimum ?? '?');
  put('decision', decision);
  put('reason', reason);
  get('held').hidden = items !== null;
  get('items').hidden = items === null;
  get('items').replaceChildren(...(items ?? []).map(item => {
    const li = document.createElement('li');
    li.textContent = item.statement;
    return li;
  }));
  put('joined', row.evidence === 'assess' ? c.extra : c.joined);
  put('sha', 'SHA-256  ' + row.sha256);
  const { stop, pendingBytes, signal, recovered } = frame;
  const { context, ...projection } = recovered;
  put('trace', JSON.stringify({ stop, signal, pendingBytes, projection, read: row }, null, 2));
  put('announcement', [c.active(generation), c['floor-label'], minimum ?? c.absent,
    decision, reason, items?.map(item => item.statement).join(' ') ?? c.held].join('. '));
}
get('language').addEventListener('click', () => { lang = lang === 'zh' ? 'en' : 'zh'; paint(); });
for (const input of document.querySelectorAll('input')) input.addEventListener('change', paint);
paint();
