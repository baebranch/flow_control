// Driver spike: confirms node:sqlite works in the Electron main process (WAL, transactions, FKs).
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const out = process.env.SPIKE_OUT || path.join(process.cwd(), 'logs-spike.txt');
const lines = [`electron=${process.versions.electron} node=${process.versions.node} platform=${process.platform}`];
try {
  const { DatabaseSync } = require('node:sqlite');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fc-spike-')), 'spike.flow');
  const db = new DatabaseSync(file);
  lines.push('journal_mode=' + JSON.stringify(db.prepare('PRAGMA journal_mode = WAL').get()));
  db.exec('PRAGMA foreign_keys = ON; CREATE TABLE a(id TEXT PRIMARY KEY); CREATE TABLE b(id TEXT PRIMARY KEY, a TEXT REFERENCES a(id) ON DELETE CASCADE)');
  db.exec('BEGIN IMMEDIATE');
  db.prepare('INSERT INTO a VALUES (?)').run('x');
  db.prepare('INSERT INTO b VALUES (?, ?)').run('y', 'x');
  db.exec('COMMIT');
  db.prepare('DELETE FROM a WHERE id = ?').run('x');
  lines.push('cascade_ok=' + (db.prepare('SELECT COUNT(*) AS c FROM b').get().c === 0));
  lines.push('sqlite_version=' + db.prepare('SELECT sqlite_version() AS v').get().v);
  db.close();
  lines.push('RESULT=OK');
} catch (err) {
  lines.push('RESULT=FAIL ' + (err && err.stack ? err.stack : String(err)));
}
fs.writeFileSync(out, lines.join('\n') + '\n');
app.whenReady().then(() => app.quit());
