#!/usr/bin/env node
import { cli, define } from 'gunshi';
import inquirer, { DistinctQuestion } from 'inquirer';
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
      if (error.name === 'ExitPromptError') {
        process.exit(0);
      }

      console.error(error);
      process.exit(1);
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

cli(process.argv.slice(2), mainCommand, {
  name: 'mcutil',
  version: pkg.version ?? '0.0.0',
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
  console.error(error);
  process.exitCode = 1;
});
