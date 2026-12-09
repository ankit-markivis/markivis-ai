import argon2 from 'argon2';

// Argon2id, 64 MiB, t=3, p=1. Above the OWASP minimum (19 MiB, t=2, p=1); ~100-200 ms on this class of CPU.
const OPTIONS = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 } as const;

export const hashPassword = (plain: string) => argon2.hash(plain, OPTIONS);

/** False (never throws) for a wrong password or a malformed hash. */
export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

export const needsRehash = (hash: string) => argon2.needsRehash(hash, OPTIONS);

let dummy: Promise<string> | undefined;
/** Hash for unknown emails, so sign-in takes the same time whether or not the account exists. */
export const dummyHash = () => (dummy ??= hashPassword('dummy-password-for-timing'));
