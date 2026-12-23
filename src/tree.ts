// The library's folders as a tree.
import type { Library } from "./engine";

export interface FolderNode { root: string; folder: string; name: string; count: number; children: FolderNode[] }

/** One collator for every name comparison: much quicker than localeCompare with options each time. */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export const byName = (a: string, b: string) => collator.compare(a, b);

export function buildTree(lib: Pick<Library, "roots" | "songs">): FolderNode[] {
  return lib.roots.map((r) => {
    const top: FolderNode = { root: r.path, folder: "", name: r.name, count: 0, children: [] };
    const made = new Map<string, FolderNode>();
    for (const s of lib.songs) {
      if (s.root !== r.path) continue;
      top.count++;
      let node = top;
      const parts = s.folder ? s.folder.split("/") : [];
      parts.forEach((p, i) => {
        const folder = parts.slice(0, i + 1).join("/");
        let child = made.get(folder);
        if (!child) {
          made.set(folder, (child = { root: r.path, folder, name: p, count: 0, children: [] }));
          node.children.push(child);
        }
        child.count++;
        node = child;
      });
    }
    const sort = (n: FolderNode) => {
      n.children.sort((a, b) => byName(a.name, b.name));
      n.children.forEach(sort);
    };
    sort(top);
    return top;
  });
}
