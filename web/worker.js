import { parseProfile } from '../src/parser.mjs';
import { diffProfiles } from '../src/diff.mjs';

export function computeComparison({ beforeRaw, afterRaw, normalize }) {
  const before = parseProfile(beforeRaw);
  const after = parseProfile(afterRaw);
  const { stackRegressions, ...diff } = diffProfiles(before, after, { normalize });
  return { beforeFormat: before.format, afterFormat: after.format, diff };
}

if (typeof DedicatedWorkerGlobalScope !== 'undefined' && self instanceof DedicatedWorkerGlobalScope) {
  self.addEventListener('message', ({ data }) => {
    try {
      self.postMessage({ result: computeComparison(data) });
    } catch (error) {
      self.postMessage({ error: error.message });
    }
  });
}
