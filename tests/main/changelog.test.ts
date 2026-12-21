import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractNotes, isPrerelease } from '../../scripts/changelog.ts';

const SAMPLE = `# Changelog

## [Unreleased]

### Added
- Something not released yet

## [0.2.0] - 2026-12-21

### Added
- Electron app
- MCP server

### Removed
- Python

## [0.1.10] - 2025-02-01

- Ten

## [0.1.0] - 2025-01-02

- First

[Unreleased]: https://example.test/compare/v0.2.0...HEAD
[0.2.0]: https://example.test/compare/v0.1.0...v0.2.0
`;

describe('extractNotes', () => {
  it('returns the section body for a version, without the heading', () => {
    expect(extractNotes(SAMPLE, '0.2.0')).toBe('### Added\n- Electron app\n- MCP server\n\n### Removed\n- Python');
  });

  it('stops at the next version heading, and at the link references after the last section', () => {
    expect(extractNotes(SAMPLE, '0.1.10')).toBe('- Ten');
    expect(extractNotes(SAMPLE, '0.1.0')).toBe('- First');
  });

  it('does not confuse 0.1.1 with 0.1.10 or 0.1.0', () => {
    expect(extractNotes(SAMPLE, '0.1.1')).toBeNull();
    expect(extractNotes(SAMPLE, '0.1.10')).toBe('- Ten');
  });

  it('treats dots in the version literally', () => {
    expect(extractNotes(SAMPLE, '0x2x0')).toBeNull();
  });

  it('returns null for unknown versions and for empty sections', () => {
    expect(extractNotes(SAMPLE, '9.9.9')).toBeNull();
    expect(extractNotes('## [1.0.0] - 2026-01-01\n\n## [0.9.0] - 2025-01-01\n- x\n', '1.0.0')).toBeNull();
  });

  it('handles Windows line endings and headings without brackets or a v prefix', () => {
    expect(extractNotes('## 1.2.3 - 2026-01-01\r\n\r\n- crlf\r\n', '1.2.3')).toBe('- crlf');
    expect(extractNotes('## [v1.2.3]\n- tagged\n', '1.2.3')).toBe('- tagged');
  });
});

describe('isPrerelease', () => {
  it('flags hyphenated versions only', () => {
    expect(isPrerelease('1.0.0')).toBe(false);
    expect(isPrerelease('1.0.0-beta.1')).toBe(true);
  });
});

describe('the real CHANGELOG.md', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  const version = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version;

  it('has notes for the version in package.json, so a push to main can be released', () => {
    expect(extractNotes(changelog, version)).not.toBeNull();
  });

  it('keeps an Unreleased section for the next changes', () => {
    expect(changelog).toMatch(/^## \[Unreleased\]/m);
  });
});
