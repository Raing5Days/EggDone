export interface DragTask {
  id: number;
  pinned: boolean;
  completed: boolean;
}

export interface DragMarker {
  id: number;
  after: boolean;
}

export interface DragSession {
  id: number;
  peers: number[];
  target: number;
  marker: DragMarker | null;
}

export type DragAction =
  | { type: "over"; value: unknown; rowId: number; y: number; height: number; visible: () => readonly DragTask[] }
  | { type: "leave" }
  | { type: "commit"; taskIds: readonly number[] }
  | { type: "cancel" };

export interface DragResult {
  session: DragSession | null;
  order: number[] | null;
  started: boolean;
}

export const DRAG_LEAVE_GRACE_MS = 80;
export const DRAG_RELEASE_GRACE_MS = 120;
export const DRAG_WATCHDOG_MS = 15000;

// Peers are fixed when the drag begins so list re-renders or a late filter change mid-drag
// cannot alter the pool being reordered.
export function beginDrag(id: number, visible: readonly DragTask[]): DragSession | null {
  const task = visible.find(t => t.id === id);
  if (!task) return null;
  const peers = visible.filter(t => t.pinned === task.pinned && t.completed === task.completed).map(t => t.id);
  return { id, peers, target: peers.indexOf(id), marker: null };
}

export function overDrag(session: DragSession, rowId: number, y: number, height: number, visible: () => readonly DragTask[]): DragSession {
  const peers = session.peers;
  if (rowId === session.id) {
    const home = peers.indexOf(session.id);
    if (session.marker || session.target !== home) return { ...session, target: home, marker: null };
    return session;
  }
  const peerIndex = peers.indexOf(rowId);
  if (peerIndex >= 0) {
    const draggedIndex = peers.indexOf(session.id);
    const index = peerIndex > draggedIndex ? peerIndex - 1 : peerIndex;
    // A row's handle sits just above its geometric middle. Put the before/after boundary a
    // little lower so hovering the handle always means "before this row", whichever side the
    // pointer enters from, and add a narrow dead band so a resting pointer does not flip the
    // line between the two edges of one row.
    const mid = height / 2 + 6;
    const after = session.marker?.id === rowId
      ? session.marker.after ? y >= mid - 3 : y >= mid + 3
      : y >= mid;
    const target = after ? index + 1 : index;
    if (target !== session.target || session.marker?.id !== rowId || session.marker?.after !== after) {
      return { ...session, target, marker: { id: rowId, after } };
    }
    return session;
  }
  const list = visible();
  const row = list.findIndex(t => t.id === rowId);
  const first = list.findIndex(t => t.id === peers[0]);
  const last = list.findIndex(t => t.id === peers[peers.length - 1]);
  if (row < 0 || first < 0 || last < 0) return session;
  if (row < first) {
    if (session.target !== 0 || session.marker?.id !== peers[0] || session.marker?.after !== false) {
      return { ...session, target: 0, marker: { id: peers[0], after: false } };
    }
  } else if (row > last) {
    const lastId = peers[peers.length - 1];
    const outside = peers.length - 1;
    if (session.target !== outside || session.marker?.id !== lastId || session.marker?.after !== true) {
      return { ...session, target: outside, marker: { id: lastId, after: true } };
    }
  }
  return session;
}

// The transition function has one terminal state: commit and cancel both end with no session.
// Commit yields the full task order only when it actually moves a peer; no-op drops still end
// the session without writing to the database.
export function dragReducer(session: DragSession | null, action: DragAction): DragResult {
  switch (action.type) {
    case "over": {
      if (typeof action.value !== "number") return { session, order: null, started: false };
      let active = session;
      let started = false;
      if (!active || active.id !== action.value) {
        const next = beginDrag(action.value, action.visible());
        if (!next) return { session: active, order: null, started: false };
        active = next;
        started = true;
      }
      const updated = overDrag(active, action.rowId, action.y, action.height, action.visible);
      return { session: updated, order: null, started };
    }
    case "leave":
    case "cancel":
      return { session: null, order: null, started: false };
    case "commit": {
      if (!session) return { session: null, order: null, started: false };
      const rest = session.peers.filter(id => id !== session.id);
      rest.splice(Math.max(0, Math.min(rest.length, session.target)), 0, session.id);
      if (rest.every((id, index) => id === session.peers[index])) return { session: null, order: null, started: false };
      const slots = new Set(session.peers);
      // A stale or partial task snapshot must not drop or duplicate peer ids when reordering.
      if (action.taskIds.filter(id => slots.has(id)).length !== session.peers.length) {
        return { session: null, order: null, started: false };
      }
      let next = 0;
      const order = action.taskIds.map(id => slots.has(id) ? rest[next++] : id);
      return { session: null, order, started: false };
    }
  }
}
