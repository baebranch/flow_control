// Lets Node run the app's own TypeScript (which imports "../db/database" without an extension) from a script.
// Used with: node --experimental-transform-types --import ./scripts/outline/register-ts.mjs scripts/outline/cli.ts
import { register } from 'node:module';

register('./resolve-hook.mjs', import.meta.url);
