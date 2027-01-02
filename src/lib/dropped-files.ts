import { folderOf } from '../../shared/background-folders.mjs';

export interface FolderFile { file: File; folder: string }

/** Files of a file or folder dialog, with the category that they get. */
export const pickedFiles = (files: FileList | null): FolderFile[] =>
  [...(files || [])].map(file => ({ file, folder: folderOf(file.webkitRelativePath) }));

async function walk(entry: FileSystemEntry, out: FolderFile[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    out.push({ file, folder: folderOf(entry.fullPath) });
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // A folder is handed out in portions of a hundred.
  for (;;) {
    const part = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!part.length) return;
    for (const child of part) await walk(child, out);
  }
}

/** Everything that was dropped, folders included. Must be called while the drop is handled. */
export function droppedFiles(data: DataTransfer): Promise<FolderFile[]> {
  const entries = [...data.items].map(item => item.webkitGetAsEntry()).filter(entry => entry !== null);
  const plain = [...data.files];
  return (async () => {
    const out: FolderFile[] = [];
    if (!entries.length) return plain.map(file => ({ file, folder: '' }));
    for (const entry of entries) await walk(entry, out);
    return out;
  })();
}
