import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listenForOpenedDocuments } from './native-open';
const mocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));
let signal: () => void, cleanup: (() => void) | undefined;
const file = { path: '/documents/test.docx', name: 'test.docx', bytes: [1,2] };
beforeEach(() => { vi.useFakeTimers(); mocks.invoke.mockReset().mockResolvedValue(null); mocks.listen.mockReset().mockImplementation(async (_event, callback) => { signal = callback; return vi.fn(); }); });
afterEach(() => { cleanup?.(); vi.useRealTimers(); });
it('retains cold start requests and listens before consuming them', async () => {
  mocks.invoke.mockResolvedValueOnce(file).mockResolvedValue(null);
  const open = vi.fn(async () => {});
  cleanup = await listenForOpenedDocuments({ busy: () => false, open, error: vi.fn() });
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith(file));
  expect(mocks.listen.mock.invocationCallOrder[0]).toBeLessThan(mocks.invoke.mock.invocationCallOrder[0]);
});
it('defers OS open during an editor save/dialog, then consumes it once', async () => {
  let busy = true;
  mocks.invoke.mockResolvedValueOnce(file).mockResolvedValue(null);
  const open = vi.fn(async () => {});
  cleanup = await listenForOpenedDocuments({ busy: () => busy, open, error: vi.fn() });
  signal(); signal(); expect(mocks.invoke).not.toHaveBeenCalled();
  busy = false; await vi.advanceTimersByTimeAsync(200);
  expect(open).toHaveBeenCalledOnce();
});
it('serializes runtime events and keeps later valid files after a rejected one', async () => {
  const open = vi.fn(async () => {}), error = vi.fn();
  cleanup = await listenForOpenedDocuments({ busy: () => false, open, error });
  await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledOnce());
  mocks.invoke.mockRejectedValueOnce(new Error('Invalid document')).mockResolvedValueOnce(file).mockResolvedValue(null);
  signal(); signal(); await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(error).toHaveBeenCalledOnce();
});
