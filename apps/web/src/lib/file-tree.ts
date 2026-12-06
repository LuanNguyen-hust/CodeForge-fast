export interface FileTreeInput {
  path: string;
  readOnly: boolean;
  isDirty: boolean;
}

export interface FileTreeNode {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  readOnly: boolean;
  isDirty: boolean;
  children: FileTreeNode[];
}

interface MutableDirNode {
  name: string;
  path: string;
  kind: 'dir';
  dirs: Map<string, MutableDirNode>;
  files: FileTreeNode[];
}

function finalizeDir(dir: MutableDirNode): FileTreeNode {
  const dirChildren = Array.from(dir.dirs.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(finalizeDir);

  const fileChildren = [...dir.files].sort((a, b) => a.name.localeCompare(b.name));
  const children = [...dirChildren, ...fileChildren];
  const isDirty = children.some((child) => child.isDirty);

  return {
    name: dir.name,
    path: dir.path,
    kind: 'dir',
    readOnly: false,
    isDirty,
    children,
  };
}

export function buildFileTree(files: readonly FileTreeInput[]): FileTreeNode[] {
  const root: MutableDirNode = {
    name: '',
    path: '',
    kind: 'dir',
    dirs: new Map(),
    files: [],
  };

  for (const item of files) {
    const segments = item.path.split('/').filter((seg) => seg.length > 0);
    if (segments.length === 0) continue;

    let current = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      let nextDir = current.dirs.get(seg);
      if (!nextDir) {
        const dirPath = current.path ? `${current.path}/${seg}` : seg;
        nextDir = {
          name: seg,
          path: dirPath,
          kind: 'dir',
          dirs: new Map(),
          files: [],
        };
        current.dirs.set(seg, nextDir);
      }
      current = nextDir;
    }

    const fileName = segments[segments.length - 1];
    current.files.push({
      name: fileName,
      path: item.path,
      kind: 'file',
      readOnly: item.readOnly,
      isDirty: item.isDirty,
      children: [],
    });
  }

  return finalizeDir(root).children;
}
