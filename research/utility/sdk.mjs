// Line-framed local bridge. Limit calls to recording, synchronized retrieval, and read-only review.
import { createInterface } from 'node:readline';
import { startMcpClient } from '../../dist-test/examples/clients/mcp.js';
const [repoRoot, dbPath, comparisonServer] = process.argv.slice(2);
const client = await startMcpClient({ repoRoot, dbPath, scopeId:'fixture', comparisonServer });
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
send({ready:true});
try {
  for await (const line of createInterface({input:process.stdin})) {
    const {name,payload} = JSON.parse(line);
    if (!(name === 'memory_reconcile' && payload.mode === 'review') && !['memory_remember','memory_recall'].includes(name)) throw new Error('Unexpected operation');
    send(await client.call(name,payload));
  }
} finally { await client.close(); }
