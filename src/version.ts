import { createRequire } from 'node:module'

/** The package version, so `npm version` in package.json is the only place it changes. */
export const VERSION: string = createRequire(import.meta.url)('../package.json').version
