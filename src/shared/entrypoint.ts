import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Returns true when the current Node/Bun process directly executes the module at `metaUrl`. */
export const isDirectExecution = (metaUrl: string): boolean => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return resolve(entry) === resolve(fileURLToPath(metaUrl));
  }
};
