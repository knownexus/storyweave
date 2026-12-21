import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

test('stdio transport: line-delimited JSON-RPC end to end (no network needed)', async () => {
  const child = spawn(process.execPath, ['src/stdio.mjs'], { env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = [];
  let buffer = '';
  child.stdout.on('data', (d) => {
    buffer += d;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buffer.slice(0, i)));
      buffer = buffer.slice(i + 1);
    }
  });
  const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  child.stdin.write('not json\n');
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_scene_context', arguments: {} } });
  child.stdin.end();
  await new Promise((resolve) => child.on('close', resolve));
  assert.equal(lines.length, 4, 'the notification gets no reply');
  const byId = (id) => lines.find((l) => l.id === id);
  assert.equal(byId(1).result.serverInfo.name, 'Storyweave');
  assert.equal(byId(2).result.tools.length, 15);
  assert.equal(lines.find((l) => l.error?.code === -32700).id, null);
  assert.equal(byId(3).result.structuredContent.code, 'CONFIG_REPO', 'unconfigured server fails closed without calling GitHub');
});
