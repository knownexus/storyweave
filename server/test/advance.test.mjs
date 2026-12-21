import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRpc } from '../src/rpc.mjs';
import { isControl, tailStats } from '../src/advance.mjs';
import { FILES, fakeGithub } from './fake-github.mjs';

const WRITES = { STORYWEAVE_REPO: 'o/n', GITHUB_TOKEN: 'ghp_read', GITHUB_WRITE_TOKEN: 'ghp_write', STORYWEAVE_CHECKPOINT_WRITES: 'enabled' };
const OLD = ['hello there', 'Hi, welcome in.', 'second', 'reply two'];
const tail = (...texts) => texts.map((text, i) => ({ role: i % 2 ? 'assistant' : 'user', text }));
const run = async (args, env = WRITES) => {
  const g = fakeGithub({ ...FILES });
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'advance_transcript', arguments: { enabled: true, active_rp: true, ...args } } }, { env, fetcher: g.fetcher });
  return { v: r.result.structuredContent, g };
};
// Realistic replies run to several paragraphs; one-line replies are what the truncation guard refuses.
const many = (n, reply = (i) => `reply ${i}\n\nThe room settles around you.`) => tail(...OLD, ...Array.from({ length: n * 2 }, (_, i) => (i % 2 ? reply(i) : `turn ${i}`)));

test('control detection and deterministic counting', () => {
  assert.equal(isControl('((pause))'), true);
  assert.equal(isControl('/autotranscript off'), true);
  assert.equal(isControl('[[checkpoint]]'), true);
  assert.equal(isControl('((a)) then I walk in'), false);
  assert.equal(isControl('((a)) and ((b))'), false);
  assert.equal(isControl('*I watch*'), false);
  const s = tailStats([{ role: 'user', text: '*I watch*' }, { role: 'assistant', text: 'ok' }, { role: 'user', text: '((note))' }, { role: 'user', text: 'é' }], 2, 1);
  assert.deepEqual([s.user_turns, s.bytes, s.due], [2, 9 + 2 + 8 + 2, true]);
});

test('below threshold: WAITING, and no GitHub request at all', async () => {
  const { v, g } = await run({ visible_tail: tail('hi', 'hello', 'again') });
  assert.equal(v.status, 'WAITING');
  assert.deepEqual([v.transcript_stats.user_turns, v.transcript_stats.exchange_threshold, v.transcript_stats.size_threshold_kb], [2, 8, 20]);
  assert.equal(g.calls.length, 0);
});

test('pause, inactive and control-only never write, even when due', async () => {
  const big = many(10);
  for (const [over, status] of [[{ enabled: false }, 'PAUSED'], [{ active_rp: false }, 'INACTIVE']]) {
    const { v, g } = await run({ visible_tail: big, ...over });
    assert.equal(v.status, status);
    assert.equal(v.transcript_stats.due, true);
    assert.equal(g.calls.length, 0);
  }
  const ctl = await run({ visible_tail: [...big, { role: 'user', text: '((pause))' }] });
  assert.equal(ctl.v.status, 'CONTROL_ONLY');
  assert.equal(ctl.g.calls.length, 0);
});

test('due by exchanges: saves via capture_visible_tail, verifies, and returns a notice', async () => {
  const { v, g } = await run({ visible_tail: many(8), scene: 'Kitchen' });
  assert.equal(v.status, 'CAPTURED');
  assert.equal(v.verified, true);
  assert.deepEqual(v.transcript_stats.due_by, ['exchanges']);
  assert.match(v.notification, /^\(\(Transcript saved: CAP-MN-\d{8}-000002 · commit ccccccc\.\)\)$/);
  assert.equal(g.puts.written.length, 1);
  assert.equal(g.puts.written[0].auth, 'Bearer ghp_write');
  assert.equal(v.message_count, 16, 'the four already-captured messages were dropped by overlap');
});

test('due by size alone', async () => {
  const { v } = await run({ visible_tail: tail(...OLD, 'x'.repeat(21_000), 'ok'), size_threshold_kb: 20 });
  assert.equal(v.status, 'CAPTURED');
  assert.deepEqual(v.transcript_stats.due_by, ['size']);
});

test('custom thresholds, already-captured tails and retry guard', async () => {
  assert.equal((await run({ visible_tail: tail('a', 'b', 'c'), exchange_threshold: 2 })).v.status, 'CAPTURED');
  const noop = await run({ visible_tail: tail(...OLD), exchange_threshold: 1 });
  assert.equal(noop.v.status, 'ALREADY_CAPTURED');
  assert.equal(noop.g.puts.written.length, 0);
  const blocked = await run({ visible_tail: many(9), retry_blocked: true });
  assert.equal(blocked.v.status, 'RETRY_BLOCKED');
  assert.equal(blocked.g.puts.written.length, 0);
  assert.equal(blocked.v.transcript_stats.due, true, 'fresh counts are still returned');
});

test('failures are reported as not saved and ask to block retries', async () => {
  const off = await run({ visible_tail: many(9) }, { ...WRITES, STORYWEAVE_CHECKPOINT_WRITES: 'disabled' });
  assert.equal(off.v.status, 'WRITES_DISABLED');
  assert.equal(off.g.puts.written.length, 0);
  const g = fakeGithub({ ...FILES }, { deny: 403 });
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'advance_transcript', arguments: { enabled: true, active_rp: true, visible_tail: many(9) } } }, { env: WRITES, fetcher: g.fetcher });
  const v = r.result.structuredContent;
  assert.equal(v.status, 'CAPTURE_FAILED');
  assert.equal(v.retry_blocked_next, true);
  assert.ok(v.code);
  assert.notEqual(v.verified, true);
});

test('invalid input is rejected by the schema', async () => {
  const g = fakeGithub({ ...FILES });
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'advance_transcript', arguments: { visible_tail: tail('a'), enabled: true } } }, { env: WRITES, fetcher: g.fetcher });
  assert.ok(r.error || r.result.isError);
});

test('a shortened tail is refused without blocking the next automatic attempt', async () => {
  const { v, g } = await run({ visible_tail: many(9, (i) => `Kes nods ${i}.`) });
  assert.equal(v.status, 'CAPTURE_FAILED');
  assert.equal(v.code, 'TAIL_TRUNCATED');
  assert.equal(v.retry_blocked_next, false);
  assert.equal(g.puts.written.length, 0);
  assert.notEqual(v.verified, true);
});
