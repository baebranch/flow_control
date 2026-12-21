import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { Database } from '../../src/main/db/database';
import { FlowService } from '../../src/main/service/flow-service';

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length) {
    try {
      cleanups.pop()!();
    } catch {
      // ignore
    }
  }
});

export function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-test-'));
  cleanups.unshift(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function onCleanup(fn: () => void): void {
  cleanups.push(fn);
}

export function newProject(name = 'Test'): { db: Database; service: FlowService; file: string } {
  const file = path.join(tempDir(), 'test.flow');
  const db = new Database(file);
  onCleanup(() => db.close());
  const service = FlowService.initialize(db, { name });
  return { db, service, file };
}
