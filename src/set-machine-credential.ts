import { z } from 'zod';
import { BookStack, credentialsSchema } from './bookstack.js';
import { loadConfig } from './config.js';
import { machineIdentity, machineSubject } from './machine.js';
import { Store } from './store.js';
import { Vault } from './vault.js';

process.umask(0o077);
try {
  const config = loadConfig();
  if (!config.machineGrantsFile) throw new Error('Machine access is not configured');
  const subject = machineSubject.parse(process.argv[2]);
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    input += chunk;
    if (input.length > 2048) throw new Error('Credential input too large');
  }
  const credential = credentialsSchema.parse(JSON.parse(input));
  const version = await new BookStack(config).validate(credential);
  const store = new Store(config.databasePath, Vault.fromFile(config.keyringFile));
  try {
    store.save(machineIdentity(config, subject), credential, version);
  } finally {
    store.close();
  }
  console.log(JSON.stringify({ subject, validatedVersion: version, stored: true }));
} catch (error) {
  console.error(
    error instanceof z.ZodError
      ? 'Kontroller godkjent maskinidentitet og JSON-formatet for API-nøkkelen.'
      : 'Maskinnøkkelen ble ikke lagret. Kontroller API-tilgang, BookStack-versjon og driftstilgang.',
  );
  process.exitCode = 1;
}
