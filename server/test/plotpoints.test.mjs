import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PP_STATUSES, PP_TYPES, applyPlotPointOps, duePlotPoints, parsePlotPoints } from '../src/plotpoints.mjs';

const HEADER = '# Plot Points\n\n**BRANCH GUARD:** X persistent canon only.\n\n---\n\n';
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const ctx = { chapter: 2 };

test('constants', () => {
  assert.deepEqual(PP_TYPES, ['immediate', 'upcoming', 'long-term']);
  assert.deepEqual(PP_STATUSES, ['OPEN', 'DUE', 'RESOLVED', 'DROPPED']);
});

test('add allocates sequential ids and round-trips with header', () => {
  const a = applyPlotPointOps(HEADER, [{ op: 'add', title: 'Lens', type: 'upcoming', target: 2, involves: ['Ada', 'Bram'], note: 'n' }], ctx);
  assert.equal(a.points[0].id, 'PP-001');
  assert.equal(a.points[0].added, 'chapter 2');
  const b = applyPlotPointOps(a.text, [{ op: 'add', title: 'Log', type: 'long-term' }], ctx);
  assert.deepEqual(b.points.map((p) => p.id), ['PP-001', 'PP-002']);
  assert.equal(b.points[1].target, null);
  assert.ok(b.text.startsWith(HEADER));
  assert.ok(b.changes.length === 1);
  const again = applyPlotPointOps(b.text, [], ctx);
  assert.equal(again.text, b.text);
  assert.deepEqual(parsePlotPoints(again.text), parsePlotPoints(b.text));
  assert.deepEqual(parsePlotPoints(b.text)[0].involves, ['Ada', 'Bram']);
});

test('update resolves', () => {
  const a = applyPlotPointOps(HEADER, [{ op: 'add', title: 'Lens', type: 'upcoming', target: 2 }], ctx);
  const u = applyPlotPointOps(a.text, [{ op: 'update', id: 'PP-001', status: 'RESOLVED', note: 'done' }], ctx);
  const p = parsePlotPoints(u.text)[0];
  assert.equal(p.status, 'RESOLVED');
  assert.equal(p.note, 'done');
  const t = applyPlotPointOps(a.text, [{ op: 'update', id: 'PP-001', target: null }], ctx);
  assert.equal(parsePlotPoints(t.text)[0].target, null);
});

test('errors', () => {
  const a = applyPlotPointOps(HEADER, [{ op: 'add', title: 'Lens', type: 'upcoming' }], ctx).text;
  assert.equal(code(() => applyPlotPointOps(a, [{ op: 'update', id: 'PP-009', status: 'DUE' }], ctx)), 'PLOTPOINT_UNKNOWN');
  assert.equal(code(() => applyPlotPointOps(a, [{ op: 'add', title: 'LENS', type: 'upcoming' }], ctx)), 'PLOTPOINT_DUPLICATE');
  const closed = applyPlotPointOps(a, [{ op: 'update', id: 'PP-001', status: 'DROPPED' }], ctx).text;
  assert.equal(code(() => applyPlotPointOps(closed, [{ op: 'update', id: 'PP-001', status: 'OPEN' }], ctx)), 'PLOTPOINT_CLOSED');
  assert.equal(code(() => applyPlotPointOps(a, [{ op: 'add', title: 'X', type: 'bogus' }], ctx)), 'PLOTPOINTS_INVALID');
  assert.equal(code(() => applyPlotPointOps(a, [{ op: 'add', title: 'X', type: 'immediate', note: 'a\n## PP-005 — evil' }], ctx)), 'PLOTPOINTS_INVALID');
  assert.equal(code(() => applyPlotPointOps(a, [{ op: 'add', title: 'X', type: 'immediate', note: 'a\n## sneaky' }], ctx)), 'PLOTPOINTS_INVALID');
  const dup = a + '\n' + a.slice(a.indexOf('## PP-001'));
  assert.equal(code(() => parsePlotPoints(dup)), 'PLOTPOINTS_INVALID');
  assert.equal(code(() => parsePlotPoints('## PP-001 — T\n\n- **Status:** OPEN\n')), 'PLOTPOINTS_INVALID');
  assert.equal(code(() => parsePlotPoints('## PP-001 — T\n\n- **Type:** nope\n- **Status:** OPEN\n')), 'PLOTPOINTS_INVALID');
});

test('duePlotPoints', () => {
  const mk = (id, type, status, target) => ({ id, title: id, type, status, target, involves: [], note: '', added: '' });
  const pts = [mk('A', 'immediate', 'OPEN', null), mk('B', 'upcoming', 'OPEN', 3), mk('C', 'long-term', 'OPEN', null), mk('D', 'upcoming', 'RESOLVED', 2), mk('E', 'long-term', 'DUE', null)];
  assert.deepEqual(duePlotPoints(pts, 3).map((p) => p.id), ['A', 'B', 'E']);
});

test('empty file parses to no points', () => {
  assert.deepEqual(parsePlotPoints(HEADER), []);
});

const HAND = `${HEADER}## PP-001 — Lens

- **Type:** upcoming
- **Status:** OPEN
- **Target:** 2
- **Involves:** Ada
- **Note:** The lens cracks
  only when the storm peaks,
  and nobody sees it.
- **Foo:** bar
- **Added:** chapter 1

## PP-002 — Log

- **Type:** long-term
- **Status:** OPEN
- **Target:** unscheduled
- **Involves:**
- **Note:**
- **Added:** chapter 1

Owner's aside: maybe the log is forged.

Second paragraph of the aside.
`;

test('unrecognised entry content survives an update of another point, and apply->parse->apply is stable', () => {
  const pts = parsePlotPoints(HAND);
  assert.deepEqual(pts[0].extra, ['  only when the storm peaks,', '  and nobody sees it.', '- **Foo:** bar']);
  assert.deepEqual(pts[1].extra, ["Owner's aside: maybe the log is forged.", '', 'Second paragraph of the aside.']);
  const u = applyPlotPointOps(HAND, [{ op: 'update', id: 'PP-002', status: 'DUE' }], ctx);
  for (const s of ['  only when the storm peaks,', '  and nobody sees it.', '- **Foo:** bar', "Owner's aside: maybe the log is forged.", 'Second paragraph of the aside.']) {
    assert.ok(u.text.includes(s), `kept ${JSON.stringify(s)}`);
  }
  // the aside stays with PP-002 and after PP-001's extras
  assert.ok(u.text.indexOf("Owner's aside") > u.text.indexOf('## PP-002'));
  const again = applyPlotPointOps(u.text, [], ctx);
  assert.equal(again.text, u.text);
  assert.deepEqual(parsePlotPoints(again.text), parsePlotPoints(u.text));
  assert.equal(code(() => parsePlotPoints(HAND.replace('- **Foo:** bar', '## bar'))), 'PLOTPOINTS_INVALID');
});
