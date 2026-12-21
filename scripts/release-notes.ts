// Prints the CHANGELOG.md notes for a version to stdout. Used by the release workflow.
//   node scripts/release-notes.ts [version]     (defaults to the version in package.json)
// Exits 1 with a message when the version has no changelog entry, so a release cannot go out without notes.
import fs from 'node:fs';
import path from 'node:path';
import { extractNotes } from './changelog.ts';

const root = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
const version = process.argv[2] ?? pkg.version;

const notes = extractNotes(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version);
if (notes === null) {
  console.error(`CHANGELOG.md has no entry for ${version}. Add a "## [${version}] - YYYY-MM-DD" section before releasing.`);
  process.exit(1);
}
process.stdout.write(`${notes}\n`);
