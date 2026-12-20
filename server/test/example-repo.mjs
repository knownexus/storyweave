// The repo as the server sees it, with the EXAMPLE canon taken from the test fixture.
// tests/fixtures/example-repo ships with the framework, so these tests keep working in a
// story repo that has deleted canons/EXAMPLE (as docs/POPULATING.md suggests).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
export const FIXTURE = join(ROOT, 'tests/fixtures/example-repo');
// The template story.yaml: a story repo's own story.yaml is filled in and may set mode or hosts.
export const TEMPLATE_STORY = join(ROOT, 'tests/fixtures/story.yaml');

function walk(base, dir, files) {
  for (const name of readdirSync(join(base, dir))) {
    const rel = `${dir}/${name}`;
    if (name === '__pycache__' || name === '.gitkeep') continue;
    if (statSync(join(base, rel)).isDirectory()) walk(base, rel, files);
    else files[rel] = readFileSync(join(base, rel), 'utf8');
  }
  return files;
}

export function exampleRepoFiles(extra = {}) {
  const files = {};
  for (const d of ['control', 'canons']) walk(ROOT, d, files);
  for (const rel of Object.keys(files)) if (rel.startsWith('canons/EXAMPLE/')) delete files[rel];
  Object.assign(files, walk(FIXTURE, 'canons/EXAMPLE', {}));
  files['control/branch_registry.yaml'] = readFileSync(join(FIXTURE, 'control/branch_registry.yaml'), 'utf8');
  files['config/voice.yaml'] = readFileSync(join(ROOT, 'docs/examples/voice.yaml'), 'utf8');
  files['config/knowledge.yaml'] = readFileSync(join(ROOT, 'docs/examples/knowledge.yaml'), 'utf8');
  return { ...files, ...extra };
}
