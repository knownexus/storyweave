const CHAPTER = /^(\d+)_[^/]+?(?:\.r(\d+))?\.md$/;

export function chapterDirPath(canon, guided) {
  return `${canon.path}/${guided.chapter_dir}`;
}

/** Saved chapter files (NN_slug.md = revision 1, NN_slug.rK.md = revision K) in a directory at the snapshot. */
export async function listChapters(snapshot, dir) {
  const prefix = `${dir}/`;
  const out = [];
  for (const path of await snapshot.tree()) {
    if (!path.startsWith(prefix)) continue;
    const m = CHAPTER.exec(path.slice(prefix.length));
    if (m) out.push({ number: Number(m[1]), path, revision: m[2] ? Number(m[2]) : 1 });
  }
  return out.sort((a, b) => a.number - b.number || a.revision - b.revision || a.path.localeCompare(b.path));
}

export function currentChapter(chapters) {
  return chapters.reduce((m, c) => Math.max(m, c.number), 0) + 1;
}

/** Highest-numbered chapter, latest revision; null if none. */
export function lastChapter(chapters) {
  const last = chapters.reduce((b, c) => (!b || c.number > b.number || (c.number === b.number && c.revision >= b.revision) ? c : b), null);
  return last ? { number: last.number, path: last.path } : null;
}
