#!/usr/bin/env node
import {
  parseStdioServerArguments,
  StdioServerHelpRequested,
  startStdioServer,
  stdioServerUsage,
} from "./stdio.js";

async function main(): Promise<void> {
  try {
    const outcome = await startStdioServer(parseStdioServerArguments(process.argv.slice(2)));
    process.exitCode = outcome.exitCode;
  } catch (error) {
    if (error instanceof StdioServerHelpRequested) {
      process.stdout.write(`${stdioServerUsage()}\n`);
      return;
    }
    throw error;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
