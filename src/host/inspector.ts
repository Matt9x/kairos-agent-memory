import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute } from 'node:path';

export type Plan = { positional: number; keywords: string[] };
export type Inspection = {
  ok: true;
  signature: string;
  projection: string | null;
  plan?: Plan;
  flags: string[];
  defaultsId: string;
};
export type Check = { text: string; symbol: string; example?: string; plan?: Plan };
export interface Inspector {
  inspect(input: Check): Promise<Inspection>;
  close(): void;
}

export class HostError extends Error {
  constructor(readonly code: string) { super(code); }
}

const worker = fileURLToPath(new URL('../../host-assets/inspect_call.py', import.meta.url));

export function validPlan(value: unknown): value is Plan {
  const p = value as Plan | undefined;
  return !!p && Number.isInteger(p.positional) && p.positional >= 0 &&
    Array.isArray(p.keywords) && p.positional + p.keywords.length <= 256 &&
    p.keywords.every(k => typeof k === 'string' && /^[A-Za-z_]\w{0,127}$/.test(k)) &&
    p.keywords.length === new Set(p.keywords).size;
}

/** Reuse the interpreter only. Each request gets freshly read source text, never a path. */
export class PythonInspector implements Inspector {
  private child?: ChildProcessWithoutNullStreams;
  private pending?: { resolve: (v: Inspection) => void; reject: (e: HostError) => void };
  private stopped = false;

  constructor(private executable: string, private timeoutMs = 8000) {
    if (!isAbsolute(executable)) throw new HostError('PYTHON_PATH_REQUIRED');
  }

  private stop(child: ChildProcessWithoutNullStreams, code = 'INSPECTOR_UNAVAILABLE') {
    if (this.child !== child) return;
    this.child = undefined;
    this.pending?.reject(new HostError(code));
    this.pending = undefined;
    if (child.exitCode === null && !child.killed) child.kill();
  }

  private start() {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
      /^(SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP|LANG|LC_ALL)$/i.test(k)));
    const child = spawn(this.executable, ['-I', '-B', '-S', '-X', 'utf8', worker, '--stdio'], {
      windowsHide: true, stdio: 'pipe', env, cwd: dirname(worker),
    });
    this.child = child;
    child.stderr.resume();
    child.once('error', () => this.stop(child));
    child.stdin.on('error', () => this.stop(child));
    child.once('close', () => this.stop(child));
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
      if (child !== this.child) return;
      if (!this.pending || line.length > 32_768) return this.stop(child, 'INSPECTOR_PROTOCOL');
      let data;
      try { data = JSON.parse(line); } catch { return this.stop(child, 'INSPECTOR_PROTOCOL'); }
      if (data?.ok === false && /^[A-Z_]{2,40}$/.test(data.code)) {
        this.pending.reject(new HostError(data.code));
      } else if (data?.ok === true && typeof data.signature === 'string' && data.signature.length < 4097 &&
          /^api\([A-Za-z0-9_., /*=]*\)$/.test(data.signature) &&
          (data.projection === null || /^py-call-v1-[a-f0-9]{64}$/.test(data.projection)) &&
          (data.plan === undefined || validPlan(data.plan)) && /^[a-f0-9]{64}$/.test(data.defaultsId) &&
          Array.isArray(data.flags) && data.flags.every((f: unknown) => typeof f === 'string' && /^[a-z-]{1,40}$/.test(f))) {
        this.pending.resolve(data);
      } else return this.stop(child, 'INSPECTOR_PROTOCOL');
      this.pending = undefined;
    });
    return child;
  }

  async inspect(input: Check): Promise<Inspection> {
    if (this.stopped || this.pending) throw new HostError('INSPECTOR_UNAVAILABLE');
    const child = this.child ?? this.start();
    const message = JSON.stringify(input);
    if (Buffer.byteLength(message) > 8_000_000) throw new HostError('LIMIT_EXCEEDED');
    const timeout = setTimeout(() => this.stop(child, 'INSPECTOR_TIMEOUT'), this.timeoutMs);
    try {
      return await new Promise<Inspection>((resolve, reject) => {
        this.pending = { resolve, reject };
        child.stdin.write(message + '\n');
      });
    } finally { clearTimeout(timeout); }
  }

  close() {
    this.stopped = true;
    if (this.child) this.stop(this.child);
  }
}
