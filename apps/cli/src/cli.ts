#!/usr/bin/env node
import { runCli } from './runner.ts'

async function main(): Promise<void> {
  try {
    process.exitCode = await runCli(process.argv.slice(2))
  } catch (error) {
    // runCli is designed not to throw; this is a last-resort guard that avoids
    // printing a stack trace (which could include environment details).
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`error: ${message}\n`)
    process.exitCode = 1
  }
}

await main()
