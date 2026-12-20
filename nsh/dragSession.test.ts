import { expect, test } from "nsh/test";
import { beginDrag, dragReducer, DRAG_LEAVE_GRACE_MS, DRAG_RELEASE_GRACE_MS, DRAG_WATCHDOG_MS, overDrag, type DragSession, type DragTask } from "./dragSession";

const visible: DragTask[] = [
  { id: 1, pinned: true, completed: false },
  { id: 2, pinned: false, completed: false },
  { id: 3, pinned: false, completed: false },
  { id: 4, pinned: false, completed: false },
  { id: 5, pinned: false, completed: true },
];

test("begin drag freezes peers inside the task's pinned and completed group", () => {
  const session = beginDrag(3, visible)!;
  expect(session).toEqual({ id: 3, peers: [2, 3, 4], target: 1, marker: null, edge: null });
  expect(beginDrag(1, visible)!.peers).toEqual([1]);
  expect(beginDrag(5, visible)!.peers).toEqual([5]);
  expect(beginDrag(99, visible)).toBe(null);
});

test("drag over places the marker with a dead band and ignores unchanged positions", () => {
  const session = beginDrag(2, visible)!;
  // Row 4 is the second peer after removing the dragged task, so "before 4" and "after 4" are valid targets.
  const after = overDrag(session, 4, 40, 54, () => visible);
  expect(after.target).toBe(2);
  expect(after.marker).toEqual({ id: 4, after: true });
  // Inside the dead band the side does not flip back.
  expect(overDrag(after, 4, 31, 54, () => visible)).toBe(after);
  expect(overDrag(after, 4, 29, 54, () => visible).marker).toEqual({ id: 4, after: false });
  // Repeated identical pointer frames return the same session object.
  const before = overDrag(session, 4, 10, 54, () => visible);
  expect(before.marker).toEqual({ id: 4, after: false });
  expect(overDrag(before, 4, 10, 54, () => visible)).toBe(before);
  expect(overDrag(before, 4, 12, 54, () => visible)).toBe(before);
});

test("drag over maps non-peer rows to the edge of the peer group and resets at the source", () => {
  const session = beginDrag(3, visible)!;
  const first = overDrag(session, 1, 20, 54, () => visible);
  expect(first.target).toBe(0);
  expect(first.marker).toEqual({ id: 2, after: false });
  const last = overDrag(session, 5, 20, 54, () => visible);
  expect(last.target).toBe(2);
  expect(last.marker).toEqual({ id: 4, after: true });
  const unknown = overDrag(session, 99, 20, 54, () => visible);
  expect(unknown).toBe(session);
  const lastAfter = overDrag(last, 5, 40, 54, () => visible);
  expect(lastAfter).toBe(last);
  expect(lastAfter.marker).toEqual({ id: 4, after: true });
  const overSource = overDrag(first, 3, 20, 54, () => visible);
  expect(overSource.target).toBe(1);
  expect(overSource.marker).toBe(null);
});

test("adjacent rows keep one visual anchor while describing the same insertion slot", () => {
  const session = beginDrag(2, visible)!;
  const afterThird = overDrag(session, 3, 40, 54, () => visible);
  expect(afterThird.target).toBe(1);
  expect(afterThird.marker).toEqual({ id: 3, after: true });
  const beforeFourth = overDrag(afterThird, 4, 10, 54, () => visible);
  expect(beforeFourth.target).toBe(1);
  expect(beforeFourth.marker).toBe(afterThird.marker);
  expect(beforeFourth.edge).toEqual({ id: 4, after: false });
  // Repeated seam crossings do not change the rendered marker or insertion slot.
  const afterThirdAgain = overDrag(beforeFourth, 3, 40, 54, () => visible);
  expect(afterThirdAgain.target).toBe(1);
  expect(afterThirdAgain.marker).toBe(afterThird.marker);
  expect(afterThirdAgain.edge).toEqual({ id: 3, after: true });
  expect(afterThirdAgain).not.toBe(beforeFourth);
  const moved = overDrag(beforeFourth, 4, 40, 54, () => visible);
  expect(moved.target).toBe(2);
  expect(moved.marker).toEqual({ id: 4, after: true });
});

test("marker stability also holds when crossing upward and through the no-op slot", () => {
  const upward = beginDrag(4, visible)!;
  const beforeThird = overDrag(upward, 3, 10, 54, () => visible);
  expect(beforeThird).toEqual({ ...upward, target: 1, marker: { id: 3, after: false }, edge: { id: 3, after: false } });
  const afterSecond = overDrag(beforeThird, 2, 40, 54, () => visible);
  expect(afterSecond.target).toBe(1);
  expect(afterSecond.marker).toBe(beforeThird.marker);
  expect(afterSecond.edge).toEqual({ id: 2, after: true });
  const beforeSecond = overDrag(afterSecond, 2, 29, 54, () => visible);
  expect(beforeSecond.target).toBe(0);
  expect(beforeSecond.marker).toEqual({ id: 2, after: false });

  const noOp = beginDrag(3, visible)!;
  const noOpAfterSecond = overDrag(noOp, 2, 40, 54, () => visible);
  expect(noOpAfterSecond.marker).toBe(null);
  const noOpBeforeFourth = overDrag(noOpAfterSecond, 4, 10, 54, () => visible);
  expect(noOpBeforeFourth.target).toBe(1);
  expect(noOpBeforeFourth.marker).toBe(null);
  expect(noOpBeforeFourth.edge).toEqual({ id: 4, after: false });
  const validAfterFourth = overDrag(noOpBeforeFourth, 4, 40, 54, () => visible);
  expect(validAfterFourth.target).toBe(2);
  expect(validAfterFourth.marker).toEqual({ id: 4, after: true });
});

test("drag over hides peer and group-edge markers when the target is the original position", () => {
  const middle = beginDrag(3, visible)!;
  const beforePrevious = overDrag(middle, 2, 10, 54, () => visible);
  expect(beforePrevious).toEqual({ ...middle, target: 0, marker: { id: 2, after: false }, edge: { id: 2, after: false } });
  const noOpAfterPrevious = overDrag(beforePrevious, 2, 40, 54, () => visible);
  expect(noOpAfterPrevious).toEqual({ ...middle, target: 1, marker: null, edge: { id: 2, after: true } });
  expect(overDrag(noOpAfterPrevious, 2, 40, 54, () => visible)).toBe(noOpAfterPrevious);
  expect(overDrag(noOpAfterPrevious, 2, 31, 54, () => visible)).toBe(noOpAfterPrevious);
  const validBeforePrevious = overDrag(noOpAfterPrevious, 2, 29, 54, () => visible);
  expect(validBeforePrevious).toEqual({ ...middle, target: 0, marker: { id: 2, after: false }, edge: { id: 2, after: false } });
  expect(overDrag(middle, 4, 10, 54, () => visible)).toEqual({ ...middle, target: 1, marker: null, edge: { id: 4, after: false } });
  expect(overDrag(middle, 4, 40, 54, () => visible)).toEqual({ ...middle, target: 2, marker: { id: 4, after: true }, edge: { id: 4, after: true } });

  const first = beginDrag(2, visible)!;
  expect(overDrag(first, 3, 10, 54, () => visible)).toEqual({ ...first, target: 0, marker: null, edge: { id: 3, after: false } });
  expect(overDrag(first, 1, 20, 54, () => visible)).toEqual({ ...first, target: 0, marker: null, edge: { id: 2, after: false } });

  const last = beginDrag(4, visible)!;
  expect(overDrag(last, 3, 40, 54, () => visible)).toEqual({ ...last, target: 2, marker: null, edge: { id: 3, after: true } });
  expect(overDrag(last, 5, 20, 54, () => visible)).toEqual({ ...last, target: 2, marker: null, edge: { id: 4, after: true } });
});

test("leave and cancel always reach the idle terminal state", () => {
  const session = beginDrag(3, visible)!;
  for (const type of ["leave", "cancel"] as const) {
    const result = dragReducer(session, { type });
    expect(result.session).toBe(null);
    expect(result.order).toBe(null);
    expect(result.started).toBe(false);
  }
  expect(dragReducer(null, { type: "cancel" }).session).toBe(null);
  expect(dragReducer(null, { type: "commit", taskIds: [1, 2, 3, 4, 5] }).order).toBe(null);
});

test("over starts a drag only for a visible numeric value and keeps the session on bad values", () => {
  const idle = dragReducer(null, { type: "over", value: 3, rowId: 4, y: 40, height: 54, visible: () => visible });
  expect(idle.started).toBe(true);
  expect(idle.session).toEqual({ id: 3, peers: [2, 3, 4], target: 2, marker: { id: 4, after: true }, edge: { id: 4, after: true } });
  const again = dragReducer(idle.session, { type: "over", value: 3, rowId: 4, y: 40, height: 54, visible: () => visible });
  expect(again.started).toBe(false);
  expect(again.session).toBe(idle.session);
  const bad = dragReducer(idle.session, { type: "over", value: "3", rowId: 4, y: 40, height: 54, visible: () => visible });
  expect(bad.session).toBe(idle.session);
  const unknown = dragReducer(null, { type: "over", value: 99, rowId: 4, y: 40, height: 54, visible: () => visible });
  expect(unknown.session).toBe(null);
  expect(unknown.started).toBe(false);
});

test("commit maps moved peers back into all task slots and clears the session", () => {
  const session: DragSession = { id: 2, peers: [2, 3, 4], target: 2, marker: { id: 4, after: true }, edge: { id: 4, after: true } };
  const moved = dragReducer(session, { type: "commit", taskIds: [1, 2, 3, 4, 5] });
  expect(moved.session).toBe(null);
  expect(moved.order).toEqual([1, 3, 4, 2, 5]);
  const home = dragReducer({ ...session, target: 0 }, { type: "commit", taskIds: [1, 2, 3, 4, 5] });
  expect(home.session).toBe(null);
  expect(home.order).toBe(null);
  const partial = dragReducer(session, { type: "commit", taskIds: [1, 2, 4, 5] });
  expect(partial.session).toBe(null);
  expect(partial.order).toBe(null);
});

test("peer rows never ask for the visible list again", () => {
  const session = beginDrag(3, visible)!;
  let reads = 0;
  const lazy = () => { reads++; return visible; };
  const next = overDrag(session, 4, 40, 54, lazy);
  expect(next.marker).toEqual({ id: 4, after: true });
  overDrag(session, 3, 20, 54, lazy);
  overDrag(next, 2, 20, 54, lazy);
  expect(reads).toBe(0);
  overDrag(session, 1, 20, 54, lazy);
  expect(reads).toBe(1);
});

test("continuous pointer frames keep state updates bounded", () => {
  const session = beginDrag(3, visible)!;
  let current: DragSession = session;
  let updates = 0;
  const frames = 600;
  for (let i = 0; i < frames; i++) {
    // Oscillate within the dead band around the before/after boundary of row 4.
    const y = i === 0 ? 40 : i % 2 === 0 ? 31 : 35;
    const next = overDrag(current, 4, y, 54, () => visible);
    if (next !== current) updates++;
    current = next;
  }
  expect(current.marker).toEqual({ id: 4, after: true });
  expect(current.edge).toEqual({ id: 4, after: true });
  // One update for the first side decision; the 600 frames inside the dead band add none.
  expect(updates).toBe(1);
  const reducers: number[] = [];
  let state: DragSession | null = session;
  for (let i = 0; i < 500; i++) {
    const result = dragReducer(state, { type: "over", value: 3, rowId: 4, y: 31, height: 54, visible: () => visible });
    if (result.session !== state) reducers.push(i);
    state = result.session;
  }
  expect(reducers.length).toBeLessThanOrEqual(1);
  expect(DRAG_LEAVE_GRACE_MS > 0 && DRAG_RELEASE_GRACE_MS > DRAG_LEAVE_GRACE_MS && DRAG_WATCHDOG_MS > DRAG_RELEASE_GRACE_MS).toBe(true);
});
