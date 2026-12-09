/** Output file naming policy shared by every export path. */

/** Make a user title safe as a Windows file stem. */
export function sanitizeName(name: string): string {
  const safe = (name ?? '').replace(/[<>:"/\\|?*]/g, '_').trim().replace(/\.+$/, '')
  return safe || 'untitled'
}

/**
 * `stem+ext`, or `stem_2`, `stem_3`, … if taken. `exists` answers whether a
 * candidate file name is already used in the output folder.
 */
export function uniqueName(stem: string, ext: string, exists: (fileName: string) => boolean): string {
  if (!exists(`${stem}${ext}`)) return `${stem}${ext}`
  for (let n = 2; ; n++) {
    if (!exists(`${stem}_${n}${ext}`)) return `${stem}_${n}${ext}`
  }
}
