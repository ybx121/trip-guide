import { z } from 'zod';
import { testConfig } from '../auth/test-site';
import { localTransaction, requestValue } from '../store/local-db';
import { notify, type LocalView } from '../store/local';
import { emptyBoard, lists, protocols, type TestTrip } from './demo';
import { desired, edit, type Replica } from './store';

const key = (trip: TestTrip, device: string) => ['trip-checklist/v1', 'test', testConfig.owner, device, trip];

function schema(trip: TestTrip) {
  const { board, operation } = protocols[trip];
  return z.strictObject({
    board, sending: operation.optional(), queue: z.array(operation).max(lists[trip].length),
    boundary: z.int().nonnegative(), contacted: z.boolean(),
  });
}
const schemas = { jeju: schema('jeju'), japan: schema('japan') };
type TripReplica = z.infer<ReturnType<typeof schema>>;

// Only the latest explicit choice for each approved item is eligible. A local
// revision is not a server version. Never replay the mixed ledger/legacy log.
function capture(trip: TestTrip, state: TripReplica, view: LocalView) {
  for (const id of lists[trip]) {
    if (!Object.hasOwn(view.checklist, id)) continue;
    const value = view.checklist[id];
    if (typeof value !== 'boolean') throw new Error('本机清单状态无效');
    const current = state.board.items[id];
    if (!current.conflict && value !== (desired(state, id)?.checked ?? current.checked)) {
      edit(state, id, value, false, current.version);
    }
  }
}

export async function enableTrip(trip: TestTrip, device: string, expectedRevision: number) {
  const scope = key(trip, device);
  await localTransaction(['progress', 'views', 'staging'], 'readwrite', async tx => {
    const store = tx.objectStore('progress');
    if (await requestValue(store.get(scope)) !== undefined) return;
    const view: LocalView | undefined = await requestValue(tx.objectStore('views').get(trip));
    if (!view || view.revision !== expectedRevision) throw new Error('本机清单已更改，请核对后重试');
    const state: TripReplica = { board: emptyBoard(trip), boundary: view.revision, contacted: false, queue: [] };
    capture(trip, state, view);
    // Preserve the pre-enrolment choices and the original log independently of acknowledgements.
    tx.objectStore('staging').add({ revision: view.revision, checklist: view.checklist,
      operations: state.queue }, scope);
    store.add(state, scope);
  });
}

// Capture local edits before applying any incoming response, including edits
// committed while the request was in flight or just before the app was closed.
export async function tripReplica(trip: TestTrip, device: string, change?: (state: Replica) => void) {
  const scope = key(trip, device);
  let refresh = false;
  const result = await localTransaction(['progress', 'views'], change ? 'readwrite' : 'readonly', async tx => {
    const store = tx.objectStore('progress');
    const raw = await requestValue(store.get(scope));
    if (raw === undefined) return;
    const state = schemas[trip].parse(raw);
    if (!change) return state;
    const views = tx.objectStore('views');
    const view: LocalView | undefined = await requestValue(views.get(trip));
    if (!view || view.revision < state.boundary) throw new Error('本机旅行版本异常');
    capture(trip, state, view);
    const previous = state.board;
    change(state);
    if (state.board !== previous) state.contacted = true;
    for (const id of lists[trip]) {
      const value = desired(state, id)?.checked ?? state.board.items[id].checked;
      if (value !== null && value !== view.checklist[id]) {
        view.checklist[id] = value;
        refresh = true;
      }
    }
    if (refresh) {
      view.revision++;
      views.put(view, trip);
    }
    store.put(schemas[trip].parse(state), scope);
    return state;
  });
  if (refresh) notify(trip);
  return result;
}
