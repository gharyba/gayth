import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createPasswordHash, credentialsPath } from '../src/server/auth.ts';

const target = credentialsPath();
const farmerPassword = randomBytes(18).toString('base64url');
const managerPassword = randomBytes(18).toString('base64url');

try {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const hashes = {
    AGRICULTEUR: createPasswordHash(farmerPassword),
    RESPONSABLE: createPasswordHash(managerPassword),
  };
  writeFileSync(target, `${JSON.stringify(hashes, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  console.log('Conservez ces mots de passe dans votre gestionnaire de mots de passe. Ils sont affichés une seule fois.');
  console.log(`agriculteur    ${farmerPassword}`);
  console.log(`responsable    ${managerPassword}`);
} catch (error) {
  const exists = error instanceof Error && 'code' in error && error.code === 'EEXIST';
  console.error(exists
    ? 'Les comptes de démonstration existent déjà. Leurs mots de passe sont inchangés.'
    : 'La configuration locale des comptes de démonstration a échoué.');
  process.exitCode = 1;
}
