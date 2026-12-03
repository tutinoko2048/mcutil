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
/** Values accepted by `--type`, each mapped to its template. */
const TYPE_ALIASES = { bp: 'bp', rp: 'rp', behavior: 'bp', resource: 'rp' } as const;
/** UUIDs and name are filled in by `freshManifest` when expanded. */
const RESOURCE_PACK_MANIFEST = {
  format_version: 3,
  header: {
    name: '',
    description: '',
    uuid: '',
    version: '1.0.0',
    min_engine_version: '1.26.0',
  },
  modules: [{ type: 'resources', uuid: '', version: '1.0.0' }],
};

export type ConflictPolicy = 'replace' | 'skip' | 'rename';
export type TemplateType = (typeof TYPE_ALIASES)[keyof typeof TYPE_ALIASES];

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

/** Puts the template for `type` into `source`, which must not exist yet. */
export async function prepareTemplate(type: TemplateType, source: string): Promise<void> {
  if (type === 'rp') {
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, 'manifest.json'), JSON.stringify(RESOURCE_PACK_MANIFEST));
    return;
  }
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
}

async function runTemplateFlow(target: string, type?: TemplateType): Promise<void> {
  if (!type) {
    ({ type } = await inquirer.prompt<{ type: TemplateType }>([
      {
        name: 'type',
        type: 'select',
        message: 'Template:',
        choices: [
          { name: 'Behavior pack (Script API)', value: 'bp' },
          { name: 'Resource pack (manifest only)', value: 'rp' },
        ],
      },
    ]));
  }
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
    await prepareTemplate(type, source);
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

export async function runInitFlow(type?: TemplateType): Promise<void> {
  await runTemplateFlow(process.cwd(), type);
}

export async function runCreateFlow(input?: string, type?: TemplateType): Promise<void> {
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
  await runTemplateFlow(resolveProjectPath(input, process.cwd()), type);
}

const typeArg = {
  type: 'enum',
  choices: Object.keys(TYPE_ALIASES) as (keyof typeof TYPE_ALIASES)[],
  description:
    'Template to expand: bp/behavior (Script API behavior pack) or rp/resource (resource pack manifest)',
} as const;

export const initCommand = define({
  name: 'init',
  description: 'Expand a pack template in the current folder',
  args: { type: typeArg },
  run: (ctx) => runInitFlow(ctx.values.type && TYPE_ALIASES[ctx.values.type]),
});

export const createCommand = define({
  name: 'create',
  description: 'Create a folder and expand a pack template',
  args: {
    type: typeArg,
    folder: {
      type: 'positional',
      required: false,
      description: 'Project folder (relative or absolute path)',
    },
  },
  run: (ctx) => runCreateFlow(ctx.values.folder, ctx.values.type && TYPE_ALIASES[ctx.values.type]),
});
