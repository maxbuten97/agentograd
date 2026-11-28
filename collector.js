#!/usr/bin/env node
// Агентоград — collector entry point for those who have the project folder:
//   node collector.js --server https://your-relay --code <code from the bot>
// Everybody else gets the same program as a single file from the relay (GET /collector.js).
// (Claude Code starts this same file as a waiter for letters: see server/program.js.)

import { run } from './server/program.js';

run(process.argv.slice(2), { program: import.meta.filename });
