import { parseRegistry, resolveCanon } from './registry.mjs';
import { Snapshot } from './snapshot.mjs';

/** Open a pinned snapshot and resolve the canon from the live registry at that same commit. */
export async function openCanon(config, fetcher, args) {
  const snapshot = await Snapshot.open(config, fetcher, args.pinned_sha);
  const registry = parseRegistry((await snapshot.read('control/branch_registry.yaml')).text);
  return { snapshot, registry, canon: resolveCanon(registry, args.canon) };
}
