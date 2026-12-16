import { fail } from './errors.mjs';
import { splitKey, stripComment, value } from './registry-yaml.mjs';

/**
 * Reader for the config/*.yaml files: nested block maps, block lists (of scalars or maps), flow
 * collections, quoted strings and comments. No anchors, multi-line scalars or tags: those are refused.
 */
export function parseYaml(text, file = 'config') {
  const lines = text.split(/\r?\n/).map((raw, i) => {
    const body = stripComment(raw).replace(/\s+$/, '');
    return { n: i + 1, indent: /^ */.exec(body)[0].length, text: body.trim() };
  }).filter((l) => l.text);
  const bad = (n, why) => fail('CONFIG_UNSUPPORTED', `${file} line ${n}: ${why}. Use simple block or flow YAML.`);
  let pos = 0;

  const val = (l, raw) => {
    try { return value(raw); } catch (e) { return bad(l.n, e.message); }
  };

  function block(indent) {
    const l = lines[pos];
    return l.text.startsWith('- ') || l.text === '-' ? list(indent) : map(indent);
  }

  function entryValue(l, rest, indent) {
    if (rest.trim()) return val(l, rest);
    const next = lines[pos];
    if (next && (next.indent > indent || (next.indent === indent && (next.text.startsWith('- ') || next.text === '-')))) return block(next.indent);
    return null;
  }

  function map(indent) {
    const out = {};
    while (pos < lines.length && lines[pos].indent === indent && !lines[pos].text.startsWith('- ')) {
      const l = lines[pos++];
      let key, rest;
      try { [key, rest] = splitKey(l.text); } catch (e) { return bad(l.n, e.message); }
      if (key in out) bad(l.n, `duplicate key ${key}`);
      out[key] = entryValue(l, rest, indent);
    }
    if (pos < lines.length && lines[pos].indent > indent) bad(lines[pos].n, 'unexpected indentation');
    return out;
  }

  function list(indent) {
    const out = [];
    while (pos < lines.length && lines[pos].indent === indent && (lines[pos].text.startsWith('- ') || lines[pos].text === '-')) {
      const l = lines[pos];
      const rest = l.text.slice(1).trim();
      if (!rest) { pos++; out.push(entryValue(l, '', indent)); continue; }
      let asMap = false;
      if (!/^[[{"']/.test(rest)) { try { splitKey(rest); asMap = true; } catch { /* a plain scalar */ } }
      if (asMap) {
        // Re-read "- key: v" as a map whose first line sits two columns in.
        const gap = l.text.length - l.text.slice(1).trimStart().length;
        lines[pos] = { n: l.n, indent: indent + gap, text: rest };
        out.push(map(indent + gap));
      } else { pos++; out.push(val(l, rest)); }
    }
    return out;
  }

  if (!lines.length) return {};
  const top = block(lines[0].indent);
  if (pos < lines.length) bad(lines[pos].n, 'unexpected content');
  return top;
}
