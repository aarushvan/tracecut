import { computeComparison } from './worker.js';

export async function compareProfiles(request, {
  signal,
  createWorker = () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
} = {}) {
  let worker;
  let reply;
  try {
    signal?.throwIfAborted();
    worker = createWorker();
    reply = await new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal?.addEventListener('abort', abort, { once: true });
      const finish = (callback, value) => {
        signal?.removeEventListener('abort', abort);
        callback(value);
      };
      worker.onmessage = ({ data }) => finish(resolve, data);
      worker.onerror = (event) => {
        event.preventDefault();
        finish(reject, new Error('Comparison worker failed to load or run.'));
      };
      worker.onmessageerror = () => finish(reject, new Error('Could not read the comparison result.'));
      try {
        worker.postMessage(request);
      } catch (error) {
        finish(reject, error);
      }
    });
  } catch {
    signal?.throwIfAborted();
    return computeComparison(request);
  } finally {
    worker?.terminate();
  }
  if (reply.error !== undefined) {
    throw new Error(reply.error);
  }
  return reply.result;
}
