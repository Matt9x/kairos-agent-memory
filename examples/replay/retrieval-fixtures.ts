// A fixed synthetic corpus. Relevance is authored by task, independently of
// token overlap, the candidate generator and the runtime eligibility decision.
export const facts = [
  ['f1', 'Uploads allow 3 retry attempts.', 'export const retryOptions = { maxRetries: 3 };'],
  ['f2', 'The retry delay is 250 milliseconds.', 'export const retryOptions = { retryDelayMs: 250 }; // 重试间隔'],
  ['f3', 'The catalog cache expires after 60 seconds.', 'export const cacheTtlSeconds = 60;'],
  ['f4', 'Uploads accept at most 2048 bytes.', 'export const maxPayloadBytes = 2048;'],
  ['f5', 'The interface opens in English.', 'export const defaultLocale = "en"; // 默认语言'],
  ['f6', 'An inactive session ends after one minute.', 'export const sessionIdleMs = 60_000;'],
  ['f7', 'Search returns 20 items per page.', 'export const pageSize = 20;'],
  ['f8', 'The archiver writes snapshots to out/backups.', 'export const backupDirectory = "out/backups";'],
  ['f9', 'The redactor masks proxyTimeoutMs in diagnostic exports.', 'redact("proxyTimeoutMs");'],
] as const;

export const distractors = {
  expired: 'retryDelayMs was 900. 重试间隔. Old retry delay.',
  stale: 'maxRetries was 9. 允许重试次数. The legacyUploadPort was 42.',
  pending: 'A pending retry policy mentions maxRetries and billingGracePeriod.',
  deleted: 'maxRetries 允许重试次数 deprecatedQueueDepth',
  foreign: 'maxRetries 审计轮转目录',
};
export type Distractor = keyof typeof distractors;

type Fact = (typeof facts)[number][0];
interface Intent {
  id: string;
  relevant: Fact[];
  identifier: string;
  chinese: string;
  synonym: string;
}

const intents: Intent[] = [
  { id: 'retry-count', relevant: ['f1'], identifier: 'maxRetries', chinese: '允许重试次数', synonym: 'retry ceiling' },
  { id: 'retry-wait', relevant: ['f2'], identifier: 'retryDelayMs', chinese: '重试间隔', synonym: 'retry delay' },
  { id: 'cache-life', relevant: ['f3'], identifier: 'cacheTtlSeconds', chinese: '缓存有效期', synonym: 'cache lifetime' },
  { id: 'upload-cap', relevant: ['f4'], identifier: 'maxPayloadBytes', chinese: '上传大小限制', synonym: 'attachment limit' },
  { id: 'locale', relevant: ['f5'], identifier: 'defaultLocale', chinese: '默认语言', synonym: 'interface language' },
  { id: 'idle', relevant: ['f6'], identifier: 'sessionIdleMs', chinese: '会话空闲超时', synonym: 'inactive session' },
  { id: 'page', relevant: ['f7'], identifier: 'pageSize', chinese: '搜索每页条数', synonym: 'items per page' },
  { id: 'backups', relevant: ['f8'], identifier: 'backupDirectory', chinese: '备份地址', synonym: 'archive location' },
  { id: 'retry-rules', relevant: ['f1', 'f2'], identifier: 'retryOptions', chinese: '重试', synonym: 'retry policy' },
];

// The proxy redaction rule names the setting but cannot answer its value.
// The other five cases have only unusable records or no matching records.
const noAnswer = [
  ['proxy-value', 'proxyTimeoutMs'],
  ['legacy-port', 'legacyUploadPort'],
  ['billing', 'billingGracePeriod'],
  ['queue', 'deprecatedQueueDepth'],
  ['audit', '审计轮转目录'],
  ['format', 'yaml header'],
] as const;

const forms = ['identifier', 'chinese', 'synonym'] as const;
export const families = [...forms, 'no-answer'] as const;
export interface QueryCase {
  id: string;
  family: (typeof families)[number];
  query: string;
  relevant: readonly string[];
}

export const questions: QueryCase[] = [
  ...intents.flatMap(intent => forms.map(family => ({
    id: `${intent.id}/${family}`, family, query: intent[family], relevant: intent.relevant,
  }))),
  ...noAnswer.map(([id, query]) => ({ id, family: 'no-answer' as const, query, relevant: [] })),
];
