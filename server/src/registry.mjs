import { fail } from './errors.mjs';

/** Parse control/branch_registry.yaml (primary, per-canon path/prefix/status/capture routing). */
export function parseRegistry(text) {
  const primary = /^primary:\s*([A-Za-z0-9_-]+)\s*$/m.exec(text)?.[1] ?? null;
  const block = /^branches:[ \t]*\n([\s\S]*?)(?=^\S|(?![\s\S]))/m.exec(text)?.[1];
  if (!block) fail('REGISTRY_INVALID', 'Registry has no branches block.');
  const starts = [...block.matchAll(/^  ([A-Z0-9_-]+):\s*$/gm)];
  const branches = {};
  starts.forEach((m, i) => {
    const part = block.slice(m.index + m[0].length, starts[i + 1]?.index ?? block.length);
    const one = (re) => re.exec(part)?.[1] ?? null;
    const path = one(/^    path:\s*(\S+)\s*$/m);
    if (!path || !/^canons\/[A-Za-z0-9_-]+$/.test(path)) fail('REGISTRY_INVALID', `Invalid registry path for ${m[1]}.`);
    if (branches[m[1]]) fail('REGISTRY_INVALID', `Duplicate registry canon ${m[1]}.`);
    branches[m[1]] = {
      path,
      prefix: one(/^    prefix:\s*([A-Z0-9_]+)(?:\s+#.*)?\s*$/m) ?? m[1],
      status: one(/^    status:\s*(\S+)\s*$/m),
      capture_root: one(/^      capture_root:\s*(\S+)\s*$/m),
      capture_manifest: one(/^      capture_manifest:\s*(\S+)\s*$/m),
    };
    const b = branches[m[1]];
    if (Boolean(b.capture_root) !== Boolean(b.capture_manifest)) fail('REGISTRY_INVALID', `${m[1]} must register capture_manifest and capture_root together.`);
    if (b.capture_root && !b.capture_root.startsWith(`${path}/`)) fail('REGISTRY_INVALID', `${m[1]} capture_root is outside its canon path.`);
  });
  if (!primary) fail('REGISTRY_INVALID', 'Registry has no primary.');
  if (!branches[primary]) fail('REGISTRY_INVALID', 'Registry primary is not a registered canon.');
  return { primary, branches };
}

/** Resolve the requested canon (case-insensitive) or the live primary. */
export function resolveCanon(registry, requested) {
  const id = String(requested || registry.primary).toUpperCase();
  const canon = registry.branches[id];
  if (!canon) fail('CANON_UNKNOWN', 'Select a registered canon ID.', { registered: Object.keys(registry.branches) });
  if (!requested && canon.status === 'legacy_frozen') fail('CANON_FROZEN', 'The registry primary is legacy_frozen.');
  return { id, ...canon };
}
