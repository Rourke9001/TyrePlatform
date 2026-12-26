import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Node gives import.meta.url as the real path, and argv as it was typed.
export const isEntryPoint = (moduleUrl) =>
  Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(moduleUrl);
