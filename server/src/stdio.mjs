#!/usr/bin/env node
// MCP over stdio: one JSON-RPC message per line. Configure with STORYWEAVE_REPO and GITHUB_TOKEN.
import { createInterface } from 'node:readline';
import { handleRpc } from './rpc.mjs';

const rl = createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let rpc;
  try {
    rpc = JSON.parse(line);
  } catch {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } }) + '\n');
    return;
  }
  const response = await handleRpc(rpc, { env: process.env });
  if (response) process.stdout.write(JSON.stringify(response) + '\n');
});
