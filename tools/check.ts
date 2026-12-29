import { execFileSync } from 'node:child_process'

import { packageCheck } from './package.ts'
import { policy } from './policy.ts'
import { portable } from './portable.ts'

function run(command: string, args: string[]): void {
  execFileSync(command, args, { stdio: 'inherit' })
}
// Build emits the library, declarations and installed usage CLI before consumer checks.
run('pnpm', ['run', 'build'])
run('pnpm', ['run', 'lint'])
run('pnpm', ['run', 'typecheck'])
run('pnpm', ['run', 'check:cli'])
// @huihua/web's build script runs both Vite production bundling and tsc --noEmit.
run('pnpm', ['--filter', '@huihua/web', 'run', 'build'])
run('pnpm', ['run', 'knip'])
await policy()
await portable()
run('pnpm', ['test'])
await packageCheck()
