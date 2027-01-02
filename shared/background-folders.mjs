// How pictures of an imported folder are sorted in the library.

/**
 * The category of a picture by its path in the chosen folder. Subfolders become
 * categories, pictures directly in the folder take its own name.
 */
export function folderOf(relativePath) {
  const parts = String(relativePath || '').split('/').filter(Boolean).slice(0, -1);
  return parts.length > 1 ? parts.slice(1).join(' - ') : parts[0] || '';
}
