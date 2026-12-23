#!/usr/bin/env node
import { createJiti } from 'jiti'

// Git installs can inherit npm's global prefix during prepare, leaving dist/cli.js missing.
await createJiti(import.meta.url).import('../src/cli.ts')
