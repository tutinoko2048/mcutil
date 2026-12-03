import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { define } from 'gunshi';
import inquirer from 'inquirer';

const execFileAsync = promisify(execFile);
const TEMPLATE_URL = 'https://github.com/tutinoko2048/scriptapi-addon-template.git';

export type ConflictPolicy = 'replace' | 'skip' | 'rename';

export function resolveProjectPath(input: string, cwd: string): string {
  return path.resolve(cwd, input.trim());
}

async function kind(filePath: string): Promise<'file' | 'directory' | 'symlink' | undefined> {
  try {
    const stat = await fs.lstat(filePath);
    if (stat.isSymbolicLink()) return 'symlink';
    if (stat.isDirectory()) return 'directory';
    return 'file';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function templateFiles(root: string, relative = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
    if (!relative && entry.name === '.git') continue;
    const name = path.join(relative, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Template contains a symlink: ${name}`);
    if (entry.isDirectory()) files.push(...(await templateFiles(root, name)));
    else if (entry.isFile()) files.push(name);
    else throw new Error(`Unsupported template entry: ${name}`);
  }
  return files;
}

function freshManifest(raw: string, addonName: string): string {
  const manifest = JSON.parse(raw) as {
    header?: { name?: string; uuid?: string };
    modules?: { uuid?: string }[];
  };
  if (!manifest.header || !Array.isArray(manifest.modules)) {
    throw new Error('Template manifest is missing header or modules.');
  }
  manifest.header.name = addonName;
  manifest.header.uuid = randomUUID();
  for (const module of manifest.modules) module.uuid = randomUUID();
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

async function checkDestination(target: string, relative: string): Promise<void> {
  const parts = path
    .dirname(relative)
    .split(path.sep)
    .filter((part) => part !== '.');
  let current = target;
  for (const part of parts) {
    current = path.join(current, part);
    const existing = await kind(current);
    if (existing && existing !== 'directory') {
      throw new Error(`Template directory conflicts with an existing entry: ${current}`);
    }
  }
}

async function uniqueName(filePath: string, reserved: Set<string>): Promise<string> {
  const parsed = path.parse(filePath);
  for (let number = 1; ; number++) {
    const candidate = path.join(parsed.dir, `${parsed.name} (${number})${parsed.ext}`);
    if (!(await kind(candidate)) && !reserved.has(candidate.toLowerCase())) return candidate;
  }
}

export async function expandTemplate(
  source: string,
  target: string,
  addonName: string,
  choosePolicy: (conflicts: string[]) => Promise<ConflictPolicy>,
): Promise<void> {
  const files = await templateFiles(source);
  const targetKind = await kind(target);
  if (targetKind && targetKind !== 'directory')
    throw new Error(`Target is not a directory: ${target}`);

  const conflicts: string[] = [];
  for (const relative of files) {
    await checkDestination(target, relative);
    const destination = path.join(target, relative);
    const existing = await kind(destination);
    if (existing && existing !== 'file')
      throw new Error(`File conflicts with an existing entry: ${destination}`);
    if (existing) conflicts.push(relative);
  }

  const policy = conflicts.length ? await choosePolicy(conflicts) : 'skip';
  const reserved = new Set(
    files
      .filter((relative) => !conflicts.includes(relative))
      .map((relative) => path.join(target, relative).toLowerCase()),
  );
  const copies: { relative: string; destination: string }[] = [];
  for (const relative of files) {
    const original = path.join(target, relative);
    const collision = conflicts.includes(relative);
    if (collision && policy === 'skip') continue;
    const destination =
      collision && policy === 'rename' ? await uniqueName(original, reserved) : original;
    reserved.add(destination.toLowerCase());
    copies.push({ relative, destination });
  }

  const manifest = copies.find(({ relative }) => relative === 'manifest.json');
  const manifestContent = manifest
    ? freshManifest(await fs.readFile(path.join(source, manifest.relative), 'utf8'), addonName)
    : undefined;

  await fs.mkdir(target, { recursive: true });
  for (const { relative, destination } of copies) {
    await fs.mkdir(path.dirname(destination), { recursive: true });
    if (relative === 'manifest.json') await fs.writeFile(destination, manifestContent!);
    else await fs.copyFile(path.join(source, relative), destination);
    console.log(`Created: ${destination}`);
  }
}

async function runTemplateFlow(target: string): Promise<void> {
  const { addonName } = await inquirer.prompt<{ addonName: string }>([
    {
      name: 'addonName',
      type: 'input',
      message: 'Addon name:',
      default: path.basename(target),
      validate: (value: string) => value.trim().length > 0 || 'Addon name is required.',
    },
  ]);
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-template-'));
  try {
    const source = path.join(temporary, 'template');
    await execFileAsync('git', [
      'clone',
      '--depth',
      '1',
      '--branch',
      'main',
      '--single-branch',
      TEMPLATE_URL,
      source,
    ]);
    await expandTemplate(source, target, addonName.trim(), async (conflicts) => {
      console.log(`${conflicts.length} existing file(s): ${conflicts.join(', ')}`);
      const { policy } = await inquirer.prompt<{ policy: ConflictPolicy }>([
        {
          name: 'policy',
          type: 'select',
          message: 'How should existing files be handled?',
          choices: [
            { name: 'Skip', value: 'skip' },
            { name: 'Replace', value: 'replace' },
            { name: 'Save template files with numbered names', value: 'rename' },
          ],
        },
      ]);
      return policy;
    });
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

export async function runInitFlow(): Promise<void> {
  await runTemplateFlow(process.cwd());
}

export async function runCreateFlow(input?: string): Promise<void> {
  if (!input) {
    const answer = await inquirer.prompt<{ folder: string }>([
      {
        name: 'folder',
        type: 'input',
        message: 'Project folder (relative or absolute path):',
        validate: (value: string) => value.trim().length > 0 || 'Folder is required.',
      },
    ]);
    input = answer.folder;
  }
  if (!input.trim()) throw new Error('Folder is required.');
  await runTemplateFlow(resolveProjectPath(input, process.cwd()));
}

export const initCommand = define({
  name: 'init',
  description: 'Expand the Script API template in the current folder',
  run: () => runInitFlow(),
});

export const createCommand = define({
  name: 'create',
  description: 'Create a folder and expand the Script API template',
  args: {
    folder: {
      type: 'positional',
      required: false,
      description: 'Project folder (relative or absolute path)',
    },
  },
  run: (ctx) => runCreateFlow(ctx.values.folder),
});
