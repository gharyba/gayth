import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

assert.match(process.version, /^v24\./, 'GHAYTH requires Node.js 24');
console.log(`Node.js ${process.version} (${process.platform}/${process.arch})`);
console.log(execFileSync('git', ['--version'], { encoding: 'utf8' }).trim());

const directory = mkdtempSync(join(tmpdir(), 'ghayth-dev00-sqlite-'));
const databasePath = join(directory, 'check.sqlite');

try {
  const writer = new DatabaseSync(databasePath);
  try {
    const mode = writer.prepare('PRAGMA journal_mode = WAL').get();
    assert.equal(mode?.journal_mode, 'wal');
    writer.exec('CREATE TABLE probe (name TEXT NOT NULL) STRICT');
    writer.prepare('INSERT INTO probe (name) VALUES (?)').run('غيث');
  } finally {
    writer.close();
  }

  const reader = new DatabaseSync(databasePath, { readOnly: true });
  try {
    assert.equal(reader.prepare('SELECT name FROM probe').get()?.name, 'غيث');
    const info = reader.prepare('SELECT sqlite_version() AS version').get();
    console.log(`SQLite ${info?.version} via node:sqlite, WAL and file-backed Unicode round trip passed`);
  } finally {
    reader.close();
  }
} finally {
  for (const file of readdirSync(directory)) {
    unlinkSync(join(directory, file));
  }
  rmdirSync(directory);
}
