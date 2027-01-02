import { chmodSync } from 'node:fs';

const entries = ['dist/cli/index.js', 'dist/mcp/server.js', 'dist/host/bin.js'];
for (const entry of entries) {
  try {
    chmodSync(entry, 0o755);
  } catch (error) {
    process.stderr.write(`kairos build: could not chmod ${entry}: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
