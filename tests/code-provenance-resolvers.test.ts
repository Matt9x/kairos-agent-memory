import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readdirSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import {
  buildFileSourceId,
  buildSectionSourceId,
  buildSymbolSourceId,
  isIgnoredPath,
  parseSourceId,
  resolveRepoPath,
} from '../src/code-provenance/sourceUri.js';
import {
  listMarkdownSections,
  listSectionSourceIds,
  parseMarkdownSections,
  resolveMarkdownSection,
} from '../src/code-provenance/markdownResolver.js';
import {
  listSymbols,
  resolveSymbolSource,
} from '../src/code-provenance/symbolResolver.js';
import { resolveSource } from '../src/code-provenance/resolver.js';

const TS_CONTENT = `// file-level comment
export function unrelated(a: number) {
  return a + 1;
}

export async function verifyToken(token: string, options = { scope: { nested: true } }): Promise<boolean> {
  // comment inside verifyToken
  /* block comment with } brace and { brace */
  const msg = 'brace } { // not comment /* not comment';
  const tpl = \`template \${token} with { braces } and // slashes\`;
  const re = /[{}//]+/g; // regex with braces
  if (re.test(msg) && tpl.includes('{')) {
    return token === 'ok';
  }
  return false;
}

export const refresh = async (id: string) => {
  const cfg = { retry: 2 };
  return id;
};

export class AuthService {
  private cache = new Map<string, string>();
  constructor(private secret: string) {}
  verifyToken(token: string): boolean {
    // method comment
    if (token === 'x') { return true; }
    return this.cache.has(token);
  }
  refreshToken(id: string) {
    return id;
  }
}

export interface TokenRecord {
  id: string;
  meta: { tags: string[] };
}

export type TokenCache = { [key: string]: { value: string } };

export class GenericStore {
  get<T extends Map<string, number>>(key: string, value: T): T {
    return value;
  }
}

export class ArrowGeneric {
  run<T extends () => void>(callback: T): T {
    callback();
    return callback;
  }
}
`;

const PY_CONTENT = `# file comment
import os


def helper(x):
    return x + 1


async def verify_token(token: str) -> bool:
    """Docstring mentioning def fake() and # not a comment."""
    # comment inside verify_token
    value = token.strip()

    if value:
        return True
    return False


class AuthService:
    """Class docstring with def pretend(): pass."""

    def __init__(self, secret):
        self.secret = secret

    async def verify_token(self, token: str):
        # method comment
        """Method docstring."""
        data = { "k": "v" }
        if token:
            return bool(data)
        return False

    def refresh_token(self, token: str):
        return token


def multi_line_verify(
    token: str,
    options: dict,
) -> bool:
    """Docstring after a multi-line signature."""
    return bool(token)


class MultiLineService(
    BaseService,
):
    def refresh(
        self,
        token: str,
    ):
        return token


def top_level():
    def nested_not_exposed():
        return 1
    return nested_not_exposed()


CONFIG = {
    "key": "value",
}
`;

function writeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'kairos-m3-resolver-'));
  for (const [relpath, content] of Object.entries(files)) {
    const full = join(dir, ...relpath.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return dir;
}

function removeRepo(dir: string): void {
  try {
    for (const file of readdirSync(dir)) {
      try { unlinkSync(join(dir, file)); } catch { /* nested dirs handled below */ }
    }
  } catch { /* ignore */ }
  // recursive cleanup via manual walk to avoid platform quirks in test teardown
  const walk = (current: string): void => {
    try {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else {
          try { unlinkSync(full); } catch { /* ignore */ }
        }
      }
      rmdirSync(current);
    } catch { /* ignore */ }
  };
  walk(dir);
}

test('source URI parsing canonicalizes and rejects traversal/invalid forms', () => {
  assert.deepEqual(parseSourceId('file:src/auth.ts'), {
    raw: 'file:src/auth.ts', level: 'file', scheme: 'file', relpath: 'src/auth.ts',
  });
  const section = parseSourceId('section:docs/auth.md#auth/token-refresh');
  assert.equal(section.relpath, 'docs/auth.md');
  assert.deepEqual(section.headingPath, ['auth', 'token-refresh']);
  assert.equal(section.raw, 'section:docs/auth.md#auth/token-refresh');
  const symbol = parseSourceId('symbol:src/auth.ts#AuthService.verifyToken');
  assert.equal(symbol.symbolPath, 'AuthService.verifyToken');
  assert.equal(symbol.raw, 'symbol:src/auth.ts#AuthService.verifyToken');
  assert.equal(parseSourceId('symbol:app/auth.py#verify_token').symbolPath, 'verify_token');

  assert.equal(buildFileSourceId('src/auth.ts'), 'file:src/auth.ts');
  assert.equal(buildSectionSourceId('docs/auth.md', ['auth', 'token-refresh']), 'section:docs/auth.md#auth/token-refresh');
  assert.equal(buildSymbolSourceId('src/auth.ts', 'AuthService.verifyToken'), 'symbol:src/auth.ts#AuthService.verifyToken');

  const invalid = [
    '', 'auth.ts', 'file:', 'file:/etc/passwd', 'file:C:/Windows/system.ini', 'file:src\\auth.ts',
    'file:../secret.txt', 'file:src/../../etc/passwd', 'file:./src/auth.ts', 'file:src//auth.ts',
    'file:src/auth.ts#frag', 'file:src/', 'section:../README.md#auth', 'section:docs/auth.md',
    'section:docs/auth.md#', 'section:docs/auth.md#../escape', 'section:docs/auth.md#a//b',
    'section:docs/auth.md##auth', 'symbol:src/auth.ts#', 'symbol:../x.ts#f', 'symbol:src/auth.ts#A..B',
    'symbol:src/auth.ts#bad space', 'unknown:src/auth.ts', 'file:src/a b.ts/',
  ];
  for (const raw of invalid) {
    assert.throws(() => parseSourceId(raw), /Source URI|Invalid|scheme|fragment|symbol|heading|path|Absolute/i, raw);
  }

  const root = writeRepo({ 'src/auth.ts': 'export const x = 1;\n' });
  try {
    assert.throws(() => resolveRepoPath(root, '../outside.txt'), /escapes repository root|normalized/i);
    assert.throws(() => resolveRepoPath(root, 'src/../../outside.txt'), /normalized|repository-relative/i);
    assert.equal(resolveRepoPath(root, 'src/auth.ts'), join(root, 'src', 'auth.ts'));
    assert.equal(isIgnoredPath('src/auth.ts'), false);
    for (const ignored of ['.git/config', 'node_modules/pkg/index.js', 'dist/index.js', 'dist-test/a.js', 'build/x.js', 'coverage/x.js']) {
      assert.equal(isIgnoredPath(ignored), true, ignored);
    }
    assert.equal(isIgnoredPath('src/generated.js', ['src/generated.js']), true);
  } finally {
    removeRepo(root);
  }
});

test('markdown ATX sections ignore fenced # lines, disambiguate duplicates and hash per-section bodies', () => {
  const markdown = `# Auth
Auth intro.

\`\`\`ts
# not a heading
## also not a heading
\`\`\`

## Token Refresh
Refresh body one.

### Details
Nested detail text.

## Token Refresh
Refresh body two.

# Billing
## Token Refresh
Billing refresh body.

### Token Refresh
Deep duplicate under billing refresh.
`;
  const sections = parseMarkdownSections(markdown);
  const paths = sections.map((section) => section.headingPath.join('/'));
  assert.deepEqual(paths, [
    'auth',
    'auth/token-refresh',
    'auth/token-refresh/details',
    'auth/token-refresh-1',
    'billing',
    'billing/token-refresh',
    'billing/token-refresh/token-refresh',
  ]);
  assert.ok(sections[0]!.content.includes('# not a heading'));
  assert.equal(sections[1]!.content, 'Refresh body one.');
  assert.equal(sections[2]!.content, 'Nested detail text.');
  assert.equal(sections[3]!.content, 'Refresh body two.');
  assert.equal(sections[6]!.content, 'Deep duplicate under billing refresh.');
  assert.equal(listMarkdownSections('docs/auth.md', markdown).length, sections.length);

  const root = writeRepo({ 'docs/auth.md': markdown });
  try {
    const first = resolveMarkdownSection(parseSourceId('section:docs/auth.md#auth/token-refresh'), { repoRoot: root });
    assert.ok(first);
    // Modifying a sibling section does not change this section's digest.
    const modified = markdown.replace('Refresh body two.', 'Refresh body two changed substantially.');
    writeFileSync(join(root, 'docs', 'auth.md'), modified, 'utf8');
    const afterSibling = resolveMarkdownSection(parseSourceId('section:docs/auth.md#auth/token-refresh'), { repoRoot: root });
    assert.equal(afterSibling?.digest, first!.digest);
    // Fenced code changes inside the target section do change its digest.
    writeFileSync(join(root, 'docs', 'auth.md'), markdown.replace('Refresh body one.', 'Refresh body one changed.'), 'utf8');
    const afterTarget = resolveMarkdownSection(parseSourceId('section:docs/auth.md#auth/token-refresh'), { repoRoot: root });
    assert.notEqual(afterTarget?.digest, first!.digest);
    // Disambiguated duplicate and cross-parent same title resolve distinctly.
    const duplicate = resolveMarkdownSection(parseSourceId('section:docs/auth.md#auth/token-refresh-1'), { repoRoot: root });
    assert.ok(duplicate);
    assert.notEqual(duplicate!.digest, afterTarget!.digest);
    assert.equal(resolveMarkdownSection(parseSourceId('section:docs/auth.md#missing'), { repoRoot: root }), null);
  } finally {
    removeRepo(root);
  }
});

test('TS/JS symbol extraction handles strings/templates/regex/comments and hashes only the target symbol', () => {
  const symbols = listSymbols('src/auth.ts', TS_CONTENT);
  for (const expected of [
    'unrelated', 'verifyToken', 'refresh', 'AuthService', 'AuthService.constructor',
    'AuthService.verifyToken', 'AuthService.refreshToken', 'TokenRecord', 'TokenCache',
    'GenericStore', 'GenericStore.get', 'ArrowGeneric', 'ArrowGeneric.run',
  ]) {
    assert.ok(symbols.includes(expected), `missing symbol ${expected} in ${symbols.join(', ')}`);
  }
  assert.ok(!symbols.some((symbol) => symbol.includes('nested')));

  const root = writeRepo({ 'src/auth.ts': TS_CONTENT, 'src/auth.mjs': TS_CONTENT });
  try {
    const base = resolveSymbolSource(parseSourceId('symbol:src/auth.ts#verifyToken'), { repoRoot: root });
    assert.ok(base);
    const content = base!.content;
    assert.ok(!content.includes('comment inside verifyToken'));
    assert.ok(!content.includes('block comment'));
    assert.ok(content.replace(/\s+/g, '').includes("returntoken==='ok'"));
    assert.ok(content.includes('brace } { // not comment'));
    assert.ok(content.includes('/[{}//]+/g'));

    // Comment and blank-line edits inside the symbol do not change its digest.
    const commentEdited = TS_CONTENT
      .replace('  // comment inside verifyToken\n', '\n  // changed comment text\n  // extra comment\n')
      .replace('  /* block comment with } brace and { brace */\n', '\n');
    writeFileSync(join(root, 'src', 'auth.ts'), commentEdited, 'utf8');
    assert.equal(resolveSymbolSource(parseSourceId('symbol:src/auth.ts#verifyToken'), { repoRoot: root })?.digest, base!.digest);

    // Changing another function in the same file does not change the target digest.
    const otherFunctionEdited = commentEdited.replace('return a + 1;', 'return a + 42;');
    writeFileSync(join(root, 'src', 'auth.ts'), otherFunctionEdited, 'utf8');
    assert.equal(resolveSymbolSource(parseSourceId('symbol:src/auth.ts#verifyToken'), { repoRoot: root })?.digest, base!.digest);

    // Logical change and signature change must change the digest.
    writeFileSync(join(root, 'src', 'auth.ts'), otherFunctionEdited.replace("token === 'ok'", "token === 'changed'"), 'utf8');
    const logicChanged = resolveSymbolSource(parseSourceId('symbol:src/auth.ts#verifyToken'), { repoRoot: root });
    assert.notEqual(logicChanged?.digest, base!.digest);
    writeFileSync(join(root, 'src', 'auth.ts'), otherFunctionEdited.replace('token: string', 'token: number'), 'utf8');
    const signatureChanged = resolveSymbolSource(parseSourceId('symbol:src/auth.ts#verifyToken'), { repoRoot: root });
    assert.notEqual(signatureChanged?.digest, base!.digest);

    // Class method slice is independent from other members and the class body around it.
    writeFileSync(join(root, 'src', 'auth.ts'), TS_CONTENT, 'utf8');
    const methodBase = resolveSymbolSource(parseSourceId('symbol:src/auth.ts#AuthService.verifyToken'), { repoRoot: root });
    assert.ok(methodBase);
    const otherMemberEdited = TS_CONTENT.replace('return id;\n  }\n}', 'return `${id}!`;\n  }\n}');
    writeFileSync(join(root, 'src', 'auth.ts'), otherMemberEdited, 'utf8');
    assert.equal(resolveSymbolSource(parseSourceId('symbol:src/auth.ts#AuthService.verifyToken'), { repoRoot: root })?.digest, methodBase!.digest);
    writeFileSync(join(root, 'src', 'auth.ts'), TS_CONTENT.replace("token === 'x'", "token === 'y'"), 'utf8');
    assert.notEqual(resolveSymbolSource(parseSourceId('symbol:src/auth.ts#AuthService.verifyToken'), { repoRoot: root })?.digest, methodBase!.digest);

    // Nested generic parameters and arrow-function constraints do not truncate the scan.
    assert.ok(resolveSymbolSource(parseSourceId('symbol:src/auth.ts#GenericStore.get'), { repoRoot: root }));
    assert.ok(resolveSymbolSource(parseSourceId('symbol:src/auth.ts#ArrowGeneric.run'), { repoRoot: root }));

    // Interface, type alias and MJS extraction work through the same resolver.
    assert.ok(resolveSymbolSource(parseSourceId('symbol:src/auth.ts#TokenRecord'), { repoRoot: root }));
    assert.ok(resolveSymbolSource(parseSourceId('symbol:src/auth.ts#TokenCache'), { repoRoot: root }));
    assert.ok(resolveSymbolSource(parseSourceId('symbol:src/auth.mjs#verifyToken'), { repoRoot: root }));
    assert.equal(resolveSymbolSource(parseSourceId('symbol:src/auth.ts#doesNotExist'), { repoRoot: root }), null);
  } finally {
    removeRepo(root);
  }
});

test('Python symbol extraction uses indentation blocks and docstring/comment awareness', () => {
  const symbols = listSymbols('app/auth.py', PY_CONTENT);
  assert.deepEqual(symbols, [
    'helper',
    'verify_token',
    'AuthService',
    'AuthService.__init__',
    'AuthService.verify_token',
    'AuthService.refresh_token',
    'multi_line_verify',
    'MultiLineService',
    'MultiLineService.refresh',
    'top_level',
  ]);
  assert.ok(!symbols.includes('pretend'));
  assert.ok(!symbols.includes('fake'));
  assert.ok(!symbols.includes('nested_not_exposed'));

  const root = writeRepo({ 'app/auth.py': PY_CONTENT });
  try {
    const base = resolveSymbolSource(parseSourceId('symbol:app/auth.py#AuthService.verify_token'), { repoRoot: root });
    assert.ok(base);
    assert.ok(base!.content.includes('def'));
    assert.ok(!base!.content.includes('# comment inside'));
    assert.ok(base!.content.includes('"""Method docstring."""'));

    const commentBlankEdited = PY_CONTENT
      .replace('        # method comment\n', '\n\n        # changed comment\n')
      .replace('        data = { "k": "v" }\n', '        data = { "k": "v" }\n\n');
    writeFileSync(join(root, 'app', 'auth.py'), commentBlankEdited, 'utf8');
    assert.equal(resolveSymbolSource(parseSourceId('symbol:app/auth.py#AuthService.verify_token'), { repoRoot: root })?.digest, base!.digest);

    const otherFunctionEdited = commentBlankEdited.replace('    return x + 1', '    return x + 99');
    writeFileSync(join(root, 'app', 'auth.py'), otherFunctionEdited, 'utf8');
    assert.equal(resolveSymbolSource(parseSourceId('symbol:app/auth.py#AuthService.verify_token'), { repoRoot: root })?.digest, base!.digest);

    writeFileSync(join(root, 'app', 'auth.py'), otherFunctionEdited.replace('return bool(data)', 'return len(data) > 0'), 'utf8');
    const logicChanged = resolveSymbolSource(parseSourceId('symbol:app/auth.py#AuthService.verify_token'), { repoRoot: root });
    assert.notEqual(logicChanged?.digest, base!.digest);

    writeFileSync(join(root, 'app', 'auth.py'), PY_CONTENT, 'utf8');
    const topBase = resolveSymbolSource(parseSourceId('symbol:app/auth.py#verify_token'), { repoRoot: root });
    assert.ok(topBase);
    writeFileSync(join(root, 'app', 'auth.py'), PY_CONTENT.replace('return True', 'return False'), 'utf8');
    assert.notEqual(resolveSymbolSource(parseSourceId('symbol:app/auth.py#verify_token'), { repoRoot: root })?.digest, topBase!.digest);

    // Multi-line def/class signatures are extracted; trailing multi-line top-level
    // statements (CONFIG = {...}) are NOT swallowed into the previous function.
    const multi = resolveSymbolSource(parseSourceId('symbol:app/auth.py#multi_line_verify'), { repoRoot: root });
    assert.ok(multi, 'multi-line def signature must resolve');
    assert.ok(multi!.content.includes('return bool(token)'));
    assert.ok(!multi!.content.includes('CONFIG'), 'multi-line top-level assignment must not be part of previous function');
    const multiClassMethod = resolveSymbolSource(parseSourceId('symbol:app/auth.py#MultiLineService.refresh'), { repoRoot: root });
    assert.ok(multiClassMethod, 'method in multi-line class signature must resolve');
    writeFileSync(join(root, 'app', 'auth.py'), PY_CONTENT.replace('"value"', '"changed"'), 'utf8');
    assert.equal(
      resolveSymbolSource(parseSourceId('symbol:app/auth.py#multi_line_verify'), { repoRoot: root })?.digest,
      multi!.digest,
      'changing a trailing top-level multiline assignment must not invalidate the function digest',
    );
    writeFileSync(join(root, 'app', 'auth.py'), PY_CONTENT.replace('return bool(token)', 'return token != ""'), 'utf8');
    assert.notEqual(
      resolveSymbolSource(parseSourceId('symbol:app/auth.py#multi_line_verify'), { repoRoot: root })?.digest,
      multi!.digest,
    );

    // Renamed / removed symbols do not resolve.
    writeFileSync(join(root, 'app', 'auth.py'), PY_CONTENT.replace('def refresh_token', 'def rotate_token'), 'utf8');
    assert.equal(resolveSymbolSource(parseSourceId('symbol:app/auth.py#AuthService.refresh_token'), { repoRoot: root }), null);
    assert.ok(resolveSymbolSource(parseSourceId('symbol:app/auth.py#AuthService.rotate_token'), { repoRoot: root }));
  } finally {
    removeRepo(root);
  }
});


test('empty files, empty Markdown parent sections and symlink escapes are never stored as sources', () => {
  const markdown = '# Parent\n## Child\nchild body\n';
  assert.deepEqual(listSectionSourceIds('docs/empty-parent.md', markdown), ['section:docs/empty-parent.md#parent/child']);

  const root = writeRepo({
    'src/empty.ts': '',
    'src/blank.py': '   \n\n',
    'docs/empty-parent.md': markdown,
  });
  const outside = writeRepo({ 'secret.txt': 'outside secret' });
  try {
    assert.equal(resolveSource('file:src/empty.ts', { repoRoot: root }), null);
    assert.equal(resolveSource('file:src/blank.py', { repoRoot: root }), null);
    assert.equal(resolveSource('section:docs/empty-parent.md#parent', { repoRoot: root }), null);
    const child = resolveSource('section:docs/empty-parent.md#parent/child', { repoRoot: root });
    assert.equal(child?.content, 'child body');

    let symlinkSupported = true;
    try {
      symlinkSync(join(outside, 'secret.txt'), join(root, 'src', 'leak.ts'), 'file');
    } catch (error) {
      symlinkSupported = false;
      const code = (error as NodeJS.ErrnoException).code;
      assert.ok(code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP', `unexpected symlink error: ${String(error)}`);
    }
    if (symlinkSupported) {
      assert.throws(() => resolveRepoPath(root, 'src/leak.ts'), /symlink|escapes repository root/i);
      assert.equal(resolveSource('file:src/leak.ts', { repoRoot: root }), null);
    }
  } finally {
    removeRepo(root);
    removeRepo(outside);
  }
});

test('resolver dispatcher routes file, section and symbol URIs and returns null for missing targets', () => {
  const root = writeRepo({
    'README.md': '# Title\nhello\n',
    'src/index.ts': 'export function greet(name: string) { return name; }\n',
  });
  try {
    const file = resolveSource('file:README.md', { repoRoot: root });
    assert.ok(file);
    assert.equal(file!.digest.length, 64);
    const section = resolveSource('section:README.md#title', { repoRoot: root });
    assert.equal(section?.content, 'hello');
    const symbol = resolveSource('symbol:src/index.ts#greet', { repoRoot: root });
    assert.ok(symbol);
    assert.equal(resolveSource('file:README.md', { repoRoot: root, ignore: [] })?.digest, file!.digest);
    assert.equal(resolveSource('section:README.md#missing', { repoRoot: root }), null);
    assert.equal(resolveSource('symbol:src/missing.ts#greet', { repoRoot: root }), null);
    assert.throws(() => resolveSource('file:../escape', { repoRoot: root }), /Source URI|normalized|relative|escapes/i);
  } finally {
    removeRepo(root);
  }
});
