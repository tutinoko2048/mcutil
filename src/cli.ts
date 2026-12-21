#!/usr/bin/env node
import { cli, define, plugin } from 'gunshi';
import inquirer, { DistinctQuestion } from 'inquirer';
import { inspect } from 'node:util';
import { linkCommand, runLinkFlow } from './commands/link';
import { pkgCommand, runPkgFlow } from './commands/pkg';
import { createCommand, initCommand, runCreateFlow, runInitFlow } from './commands/template';
import pkg from '../package.json' with { type: 'json' };

process.on('SIGINT', () => {
  process.stdout.write('\n');
  process.exit(0);
});

const mainCommand = define({
  name: 'mcutil',
  description: 'Select a core feature interactively',
  run: async () => {
    type MenuAnswers = {
      feature: 'link' | 'pkg' | 'init' | 'create';
    };

    const questions: DistinctQuestion<MenuAnswers>[] = [
      {
        name: 'feature',
        type: 'select',
        message: 'Select a core feature:',
        choices: [
          { name: 'init', value: 'init' },
          { name: 'create', value: 'create' },
          { name: 'pkg', value: 'pkg' },
          { name: 'link', value: 'link' },
        ],
      },
    ];

    const { feature } = await inquirer.prompt(questions).catch((error) => {
      if (error.name === 'ExitPromptError') process.exit(0);
      throw error;
    });

    if (feature === 'link') {
      await runLinkFlow();
    }
    if (feature === 'pkg') {
      await runPkgFlow();
    }
    if (feature === 'init') {
      await runInitFlow();
    }
    if (feature === 'create') {
      await runCreateFlow();
    }
  },
});

// Adds --debug to every command, so that gunshi accepts it and lists it in --help. Errors are
// handled outside the commands, so it is read from argv there.
const debugOption = plugin({
  id: 'mcutil:debug',
  setup: (ctx) =>
    ctx.addGlobalOption('debug', {
      type: 'boolean',
      description: 'Show the stack trace when an error occurs',
    }),
});

/** Prints the message only, or the whole error with its stack and cause with --debug. */
function formatError(error: unknown, debug: boolean): string {
  if (debug) return inspect(error);
  return `Error: ${error instanceof Error ? error.message : String(error)}`;
}

cli(process.argv.slice(2), mainCommand, {
  name: 'mcutil',
  version: pkg.version ?? '0.0.0',
  plugins: [debugOption],
  subCommands: {
    init: initCommand,
    create: createCommand,
    pkg: pkgCommand,
    link: linkCommand,
  },
}).catch((error) => {
  if (error.name === 'ExitPromptError') {
    console.log('Cancelled.');
    return;
  }
  const args = process.argv.slice(2);
  const end = args.indexOf('--');
  const debug = (end === -1 ? args : args.slice(0, end)).includes('--debug');
  console.error(formatError(error, debug));
  process.exitCode = 1;
});
