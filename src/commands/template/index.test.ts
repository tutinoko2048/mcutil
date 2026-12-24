import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vite-plus/test';
import {
  expandTemplate,
  prepareTemplate,
  resolveProjectPath,
  runCreateFlow,
  type ConflictPolicy,
} from './index';

it('resolves relative and absolute project folders', () => {
  const cwd = path.join(os.tmpdir(), 'mcutil-cwd');
  expect(resolveProjectPath('addons/example', cwd)).toBe(path.join(cwd, 'addons', 'example'));
  expect(resolveProjectPath(path.join(os.tmpdir(), 'my-addon'), cwd)).toBe(
    path.join(os.tmpdir(), 'my-addon'),
  );
});

it('expands files without .git and gives each manifest entry a distinct UUID', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-template-test-'));
  try {
    const source = path.join(root, 'source');
    const target = path.join(root, 'target');
    await fs.mkdir(path.join(source, '.git'), { recursive: true });
    await fs.mkdir(path.join(source, 'src'));
    await fs.writeFile(path.join(source, '.git', 'config'), 'not copied');
    await fs.writeFile(path.join(source, 'src', 'main.ts'), 'export {};');
    await fs.writeFile(
      path.join(source, 'manifest.json'),
      JSON.stringify({
        header: { uuid: '' },
        modules: [{ uuid: '' }, { uuid: '' }],
      }),
    );

    await expandTemplate(source, target, 'My Addon', async () => {
      throw new Error('Unexpected collision');
    });
    const manifest = JSON.parse(await fs.readFile(path.join(target, 'manifest.json'), 'utf8'));
    expect(manifest.header.name).toBe('My Addon');
    const ids = [
      manifest.header.uuid,
      ...manifest.modules.map((module: { uuid: string }) => module.uuid),
    ];
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id: string) => /^[0-9a-f-]{36}$/.test(id))).toBe(true);
    expect(await fs.readFile(path.join(target, 'src', 'main.ts'), 'utf8')).toBe('export {};');
    await expect(fs.stat(path.join(target, '.git'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('applies replace, skip, and numbered names to colliding files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-conflict-test-'));
  try {
    const source = path.join(root, 'source');
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, 'README.md'), 'template');
    await fs.writeFile(path.join(source, 'README (1).md'), 'another template file');
    await fs.writeFile(
      path.join(source, 'manifest.json'),
      JSON.stringify({ header: { uuid: '' }, modules: [] }),
    );

    for (const policy of ['replace', 'skip', 'rename'] as ConflictPolicy[]) {
      const target = path.join(root, policy);
      await fs.mkdir(target);
      await fs.writeFile(path.join(target, 'README.md'), 'existing');
      const oldUuid = randomUUID();
      await fs.writeFile(
        path.join(target, 'manifest.json'),
        JSON.stringify({ header: { uuid: oldUuid }, modules: [] }),
      );
      await expandTemplate(source, target, 'Another Addon', async (conflicts) => {
        expect(conflicts.sort()).toEqual(['README.md', 'manifest.json'].sort());
        return policy;
      });

      expect(await fs.readFile(path.join(target, 'README.md'), 'utf8')).toBe(
        policy === 'replace' ? 'template' : 'existing',
      );
      expect(await fs.readFile(path.join(target, 'README (1).md'), 'utf8')).toBe(
        'another template file',
      );
      if (policy === 'rename') {
        expect(await fs.readFile(path.join(target, 'README (2).md'), 'utf8')).toBe('template');
        const renamed = JSON.parse(
          await fs.readFile(path.join(target, 'manifest (1).json'), 'utf8'),
        );
        expect(renamed.header.uuid).not.toBe(oldUuid);
        expect(renamed.header.name).toBe('Another Addon');
      } else {
        expect(
          JSON.parse(await fs.readFile(path.join(target, 'manifest.json'), 'utf8')).header.uuid ===
            oldUuid,
        ).toBe(policy === 'skip');
      }
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('creates a resource pack with only a manifest', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-rp-test-'));
  try {
    const source = path.join(root, 'source');
    const target = path.join(root, 'target');
    await prepareTemplate('rp', source);
    await expandTemplate(source, target, 'My Pack', async () => {
      throw new Error('Unexpected collision');
    });

    expect(await fs.readdir(target)).toEqual(['manifest.json']);
    const manifest = JSON.parse(await fs.readFile(path.join(target, 'manifest.json'), 'utf8'));
    expect(manifest.header.name).toBe('My Pack');
    expect(manifest.modules.map((module: { type: string }) => module.type)).toEqual(['resources']);
    expect(manifest.header.uuid).not.toBe(manifest.modules[0].uuid);
    expect(manifest.header.uuid).toMatch(/^[0-9a-f-]{36}$/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('creates a pack without prompts when every answer is given', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-options-test-'));
  try {
    const target = path.join(root, 'target');
    const manifestName = async () =>
      JSON.parse(await fs.readFile(path.join(target, 'manifest.json'), 'utf8')).header.name;

    await runCreateFlow(target, { type: 'rp', name: ' First ' });
    expect(await manifestName()).toBe('First');

    await runCreateFlow(target, { type: 'rp', name: 'Second', conflict: 'skip' });
    expect(await manifestName()).toBe('First');

    await runCreateFlow(target, { type: 'rp', name: 'Second', conflict: 'replace' });
    expect(await manifestName()).toBe('Second');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('rejects an empty addon name', async () => {
  const target = path.join(os.tmpdir(), `mcutil-${randomUUID()}`);
  await expect(runCreateFlow(target, { type: 'rp', name: ' ' })).rejects.toThrow(
    'Addon name is required.',
  );
  await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
});
