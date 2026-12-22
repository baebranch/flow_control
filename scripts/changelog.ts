// Helpers for CHANGELOG.md (Keep a Changelog format). Only erasable TypeScript syntax,
// so Node can run it directly: `node scripts/release-notes.ts 0.2.0`.

/**
 * The notes for one version: everything under its "## [x.y.z] - date" heading,
 * up to the next "## " heading or the link references at the bottom of the file.
 * Returns null when the version has no section or the section is empty.
 */
export function extractNotes(changelog: string, version: string): string | null {
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const heading = new RegExp(`^##\\s+\\[?v?${escaped}\\]?(\\s|$)`);
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return null;

  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i]) || /^\[[^\]]+\]:\s/.test(lines[i])) {
      end = i;
      break;
    }
  }
  const body = lines.slice(start + 1, end).join('\n').trim();
  return body === '' ? null : body;
}

/** A version with a hyphen suffix (0.3.0-beta.1) is published as a pre-release. */
export function isPrerelease(version: string): boolean {
  return version.includes('-');
}
