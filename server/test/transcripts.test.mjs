import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { fakeGithub } from './fake-github.mjs';
import { exampleRepoFiles } from './example-repo.mjs';

const ENV = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read' };
const ROOT = 'canons/EXAMPLE/transcripts/live/captures';
const call = async (g, args = {}) => (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_transcript', arguments: { canon: 'EXAMPLE', ...args } } }, { env: ENV, fetcher: g.fetcher })).result.structuredContent;

function bigCapture(n) {
  const msgs = Array.from({ length: n }, (_, i) => `### ${i % 2 ? 'ASSISTANT' : 'USER'}\n\nLine ${i + 1}: ${'x'.repeat(900)}\n`).join('\n');
  return `# Storyweave Live Transcript Capture\n\nschema: storyweave-live-capture/v2\ncanon: EXAMPLE\ncapture_id: CAP-EX-20260303-000002\ncaptured_at: 2026-03-03T10:00:00Z\nsource: exact-visible-chat-tail\n\n## Exact visible messages\n\n${msgs}`;
}

test('read_transcript lists captures, packages and the saved endpoint', async () => {
  const g = fakeGithub(exampleRepoFiles());
  const r = await call(g);
  assert.equal(r.status, 'OK');
  assert.deepEqual(r.captures.ids, ['CAP-EX-20260302-000001']);
  assert.deepEqual(r.packages.ids, ['TX-EX-20260302-001']);
  assert.equal(r.saved_endpoint, 'TX-EX-20260302-001#0004');
  assert.ok(g.calls.every((c) => c.init.method === 'GET'));
});

test('read_transcript returns a whole capture verbatim, numbered from 1', async () => {
  const g = fakeGithub(exampleRepoFiles());
  const r = await call(g, { id: 'CAP-EX-20260302-000001' });
  assert.equal(r.kind, 'capture');
  assert.equal(r.total_messages, 4);
  assert.equal(r.complete, true);
  assert.deepEqual(r.messages.map((m) => [m.n, m.role]), [[1, 'USER'], [2, 'ASSISTANT'], [3, 'USER'], [4, 'ASSISTANT']]);
  assert.match(r.messages[0].text, /^\*I carry the tea tray/);
  assert.equal(r.captured_at, '2026-03-02T18:30:00Z');
});

test('read_transcript reads a package through its manifest, and #N or last: N picks messages', async () => {
  const g = fakeGithub(exampleRepoFiles());
  const end = await call(g, { id: 'TX-EX-20260302-001#0004' });
  assert.equal(end.kind, 'package');
  assert.deepEqual(end.messages.map((m) => m.n), [4]);
  assert.match(end.messages[0].text, /lamp room door creaks/);
  const tail = await call(g, { id: 'CAP-EX-20260302-000001', last: 2 });
  assert.deepEqual(tail.messages.map((m) => m.n), [3, 4]);
  assert.deepEqual((await call(g, { id: 'CAP-EX-20260302-000001', from: 2, to: 3 })).messages.map((m) => m.n), [2, 3]);
});

test('read_transcript pages long transcripts by whole messages', async () => {
  const g = fakeGithub(exampleRepoFiles({ [`${ROOT}/CAP-EX-20260303-000002.md`]: bigCapture(150) }));
  const first = await call(g, { id: 'CAP-EX-20260303-000002', max_chars: 10000 });
  assert.equal(first.total_messages, 150);
  assert.equal(first.complete, false);
  assert.equal(first.messages.length, first.next_from - 1);
  const rest = [];
  let from = first.next_from;
  while (from) {
    const page = await call(g, { id: 'CAP-EX-20260303-000002', from, max_chars: 200000 });
    rest.push(...page.messages);
    from = page.next_from;
  }
  assert.equal(first.messages.length + rest.length, 150);
  assert.match(rest.at(-1).text, /^Line 150: x+$/);
});

test('read_transcript refuses unknown IDs and out-of-range requests', async () => {
  const g = fakeGithub(exampleRepoFiles());
  assert.equal((await call(g, { id: 'CAP-EX-20990101-000009' })).code, 'TRANSCRIPT_NOT_FOUND');
  assert.equal((await call(g, { id: 'TX-EX-20990101-009' })).code, 'TRANSCRIPT_NOT_FOUND');
  assert.equal((await call(g, { id: 'CAP-EX-20260302-000001', from: 9 })).code, 'TRANSCRIPT_RANGE');
});
