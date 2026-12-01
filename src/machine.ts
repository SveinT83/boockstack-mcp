import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Principal } from './auth.js';
import { type Config, READ_SCOPE, WRITE_SCOPE, readPrivateFile } from './config.js';
import { AppError } from './errors.js';
import { hash } from './store.js';

export const MACHINE_PATH = '/mcp/machine';
export const machineSubject = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const machineToken = /^bs_agent_[A-Za-z0-9_-]{43}$/;

export const machineGrants = z
  .array(
    z
      .object({
        subject: machineSubject,
        tokenSha256: z.string().regex(/^[a-f0-9]{64}$/),
        expiresAt: z.iso.datetime(),
        allowWrite: z.boolean().default(false),
      })
      .strict(),
  )
  .max(100)
  .refine((grants) => new Set(grants.map((grant) => grant.tokenSha256)).size === grants.length);

export const machineIdentity = (config: Config, subject: string) => ({
  issuer: config.publicOrigin + MACHINE_PATH,
  subject,
});

export function verifyMachine(config: Config, token: string): Principal {
  const denied = new AppError('MCP_LOGIN_REQUIRED', 'Ugyldig eller utløpt maskinnøkkel.', 401);
  if (!config.machineGrantsFile || !machineToken.test(token)) throw denied;
  let grants: z.infer<typeof machineGrants>;
  try {
    grants = machineGrants.parse(JSON.parse(readPrivateFile(config.machineGrantsFile)));
  } catch {
    throw new AppError('MACHINE_GRANTS_UNAVAILABLE', 'Maskintilgang er utilgjengelig.', 503);
  }
  const digest = Buffer.from(hash(token), 'hex');
  const grant = grants.find((entry) =>
    timingSafeEqual(digest, Buffer.from(entry.tokenSha256, 'hex')),
  );
  if (!grant || Date.parse(grant.expiresAt) <= Date.now()) throw denied;
  return {
    ...machineIdentity(config, grant.subject),
    machine: true,
    scopes: grant.allowWrite ? [READ_SCOPE, WRITE_SCOPE] : [READ_SCOPE],
    expiresAt: Math.floor(Date.parse(grant.expiresAt) / 1000),
  };
}
