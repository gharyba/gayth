import { lstatSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { openDatabase, resetDemo } from '../src/server/db.ts';

const path = resolve('data', 'ghayth-demo.sqlite');
const directory = lstatSync(dirname(path), { throwIfNoEntry: false });
const file = lstatSync(path, { throwIfNoEntry: false });
if ((directory && !directory.isDirectory()) || (file && (!file.isFile() || file.nlink !== 1))) {
  throw new Error('La base de démonstration doit être un fichier local dans le dossier data.');
}

const db = openDatabase(path);
try {
  resetDemo(db);
  console.log('Scénario restauré dans data/ghayth-demo.sqlite · 300 TND · 2 créneaux · aucun plan.');
} finally {
  db.close();
}
