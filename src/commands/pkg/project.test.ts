import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { PACKAGES } from './packages';
import { formatDependency, loadProject, parseCatalogName, Project } from './project';
import { applyCatalogVersions, getCurrentCategory } from './index';

const [server, serverUi, , , , vanillaData] = PACKAGES;

async function loadYamlProject(cwd: string, type: 'pnpm' | 'yarn') {
  const { dependencies, workspace } = await loadProject(cwd);
  if (workspace?.type !== type) throw new Error(`Expected ${type} workspace: ${workspace?.type}`);
  return { dependencies, workspace };
}

const WORKSPACE_YAML = `packages:
  - packages/*

# shared versions
catalog:
  '@minecraft/server': 2.3.0 # pinned for now
  '@minecraft/vanilla-data': ^1.21.0

catalogs:
  mc:
    '@minecraft/server-ui': &ui 2.0.0-beta.1.21.80-stable
`;

describe('pnpm catalog', () => {
  let root: string;
  let cwd: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-catalog-test-'));
    cwd = path.join(root, 'packages', 'bp');
    await fs.mkdir(cwd, { recursive: true });
    await fs.writeFile(path.join(root, 'pnpm-workspace.yaml'), WORKSPACE_YAML);
    await fs.writeFile(path.join(root, 'pnpm-lock.yaml'), '');
    await fs.writeFile(
      path.join(cwd, 'package.json'),
      JSON.stringify({
        dependencies: { '@minecraft/vanilla-data': 'catalog:' },
        devDependencies: {
          '@minecraft/server': 'catalog: ',
          '@minecraft/server-ui': 'catalog:mc',
          '@minecraft/server-net': 'catalog:missing',
          '@minecraft/server-admin': '^2.0.0',
        },
      }),
    );
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('parses catalog names', () => {
    expect(parseCatalogName('catalog:')).toBe('default');
    expect(parseCatalogName('catalog:mc')).toBe('mc');
    expect(parseCatalogName('2.0.0')).toBeUndefined();
  });

  it('resolves catalog versions from the nearest pnpm-workspace.yaml', async () => {
    const { dependencies, workspace } = await loadProject(cwd);
    expect(workspace?.path).toBe(path.join(root, 'pnpm-workspace.yaml'));
    expect(dependencies).toEqual({
      '@minecraft/server': { specifier: 'catalog: ', catalog: 'default', resolved: '2.3.0' },
      '@minecraft/server-ui': {
        specifier: 'catalog:mc',
        catalog: 'mc',
        resolved: '2.0.0-beta.1.21.80-stable',
      },
      '@minecraft/server-net': { specifier: 'catalog:missing', catalog: 'missing' },
      '@minecraft/server-admin': { specifier: '^2.0.0', resolved: '^2.0.0' },
      '@minecraft/vanilla-data': { specifier: 'catalog:', catalog: 'default', resolved: '^1.21.0' },
    });
    expect(formatDependency(dependencies['@minecraft/server-ui'])).toBe(
      '2.0.0-beta.1.21.80-stable (catalog:mc)',
    );
    expect(formatDependency(dependencies['@minecraft/server-net'])).toBe(
      'not in catalog (catalog:missing)',
    );
    expect(formatDependency(dependencies['@minecraft/server-admin'])).toBe('^2.0.0');
    expect(formatDependency(undefined)).toBe('-');
  });

  it('tells the current category for catalog and range specifiers', async () => {
    const { dependencies } = await loadProject(cwd);
    expect(getCurrentCategory(server, dependencies['@minecraft/server'])).toBe('release');
    expect(getCurrentCategory(serverUi, dependencies['@minecraft/server-ui'])).toBe('stable-beta');
    expect(getCurrentCategory(PACKAGES[3], dependencies['@minecraft/server-admin'])).toBe(
      'release',
    );
    expect(getCurrentCategory(PACKAGES[2], dependencies['@minecraft/server-net'])).toBeUndefined();
    expect(getCurrentCategory(vanillaData, dependencies['@minecraft/vanilla-data'])).toBe('stable');
    expect(getCurrentCategory(server, { specifier: 'npm:foo@1', resolved: 'npm:foo@1' })).toBe(
      undefined,
    );
  });

  it('writes versions into catalogs keeping comments and anchors', async () => {
    const { dependencies, workspace } = await loadYamlProject(cwd, 'pnpm');
    expect(
      applyCatalogVersions(workspace, dependencies, [
        { pkg: server, version: '2.4.0' },
        { pkg: serverUi, version: '2.1.0-beta.1.21.90-stable' },
      ]),
    ).toBe(true);
    expect(workspace.yaml.toString()).toBe(
      WORKSPACE_YAML.replace('2.3.0 # pinned', '2.4.0 # pinned').replace(
        '&ui 2.0.0-beta.1.21.80-stable',
        '&ui 2.1.0-beta.1.21.90-stable',
      ),
    );
  });

  it('reports no change when versions are already in the catalog', async () => {
    const { dependencies, workspace } = await loadYamlProject(cwd, 'pnpm');
    expect(applyCatalogVersions(workspace, dependencies, [{ pkg: server, version: '2.3.0' }])).toBe(
      false,
    );
  });

  it('fails when a catalog is used without pnpm-workspace.yaml', async () => {
    await fs.rm(path.join(root, 'pnpm-workspace.yaml'));
    await expect(loadProject(cwd)).rejects.toThrow(
      '@minecraft/server uses "catalog: ", but pnpm-workspace.yaml was not found.',
    );
  });

  it('fails for package managers without catalogs', async () => {
    // pnpm-workspace.yaml alone makes the project detected as pnpm.
    await fs.rm(path.join(root, 'pnpm-workspace.yaml'));
    await fs.rm(path.join(root, 'pnpm-lock.yaml'));
    await fs.writeFile(path.join(root, 'package-lock.json'), '{}');
    await expect(loadProject(cwd)).rejects.toThrow('but npm does not support catalogs.');
  });
});

const YARNRC_YML = `nodeLinker: node-modules

# shared versions
catalog:
  '@minecraft/server': 2.3.0 # pinned for now

catalogs:
  mc:
    '@minecraft/server-ui': "2.0.0-beta.1.21.80-stable"
`;

describe('yarn catalog', () => {
  let home: string;
  let root: string;
  let cwd: string;

  beforeEach(async () => {
    // A .yarnrc.yml in a parent directory, like the one in the home directory.
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-yarn-catalog-test-'));
    await fs.writeFile(path.join(home, '.yarnrc.yml'), 'catalog:\n  "@minecraft/server": 1.0.0\n');
    root = path.join(home, 'repo');
    cwd = path.join(root, 'packages', 'bp');
    await fs.mkdir(cwd, { recursive: true });
    await fs.writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ workspaces: ['packages/*'], packageManager: 'yarn@4.19.0' }),
    );
    await fs.writeFile(path.join(root, '.yarnrc.yml'), YARNRC_YML);
    await fs.writeFile(
      path.join(cwd, 'package.json'),
      JSON.stringify({
        devDependencies: { '@minecraft/server': 'catalog:', '@minecraft/server-ui': 'catalog:mc' },
      }),
    );
  });

  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  it('resolves catalogs from .yarnrc.yml next to the root package.json', async () => {
    const { dependencies, workspace } = await loadYamlProject(cwd, 'yarn');
    expect(workspace.path).toBe(path.join(root, '.yarnrc.yml'));
    expect(dependencies).toEqual({
      '@minecraft/server': { specifier: 'catalog:', catalog: 'default', resolved: '2.3.0' },
      '@minecraft/server-ui': {
        specifier: 'catalog:mc',
        catalog: 'mc',
        resolved: '2.0.0-beta.1.21.80-stable',
      },
    });
  });

  it('writes versions into .yarnrc.yml keeping comments and quotes', async () => {
    const { dependencies, workspace } = await loadYamlProject(cwd, 'yarn');
    expect(
      applyCatalogVersions(workspace, dependencies, [
        { pkg: server, version: '2.4.0' },
        { pkg: serverUi, version: '2.1.0-beta.1.21.90-stable' },
      ]),
    ).toBe(true);
    expect(workspace.yaml.toString()).toBe(
      YARNRC_YML.replace('2.3.0 # pinned', '2.4.0 # pinned').replace(
        '"2.0.0-beta.1.21.80-stable"',
        '"2.1.0-beta.1.21.90-stable"',
      ),
    );
  });

  it('does not fall back to .yarnrc.yml outside the workspace root', async () => {
    await fs.rm(path.join(root, '.yarnrc.yml'));
    await expect(loadProject(cwd)).rejects.toThrow(
      `${path.join(root, '.yarnrc.yml')} was not found.`,
    );
  });
});

describe('bun catalog', () => {
  let root: string;
  let cwd: string;

  async function setup(rootPackageJson: object): Promise<Project> {
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(rootPackageJson));
    await fs.writeFile(path.join(root, 'bun.lock'), '');
    return loadProject(cwd);
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-bun-catalog-test-'));
    cwd = path.join(root, 'packages', 'bp');
    await fs.mkdir(cwd, { recursive: true });
    await fs.writeFile(
      path.join(cwd, 'package.json'),
      JSON.stringify({
        devDependencies: {
          '@minecraft/server': 'catalog:',
          '@minecraft/server-ui': 'catalog:mc',
          '@minecraft/server-admin': '2.0.0',
        },
      }),
    );
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const expected = {
    '@minecraft/server': { specifier: 'catalog:', catalog: 'default', resolved: '2.3.0' },
    '@minecraft/server-ui': { specifier: 'catalog:mc', catalog: 'mc', resolved: '2.0.0' },
    '@minecraft/server-admin': { specifier: '2.0.0', resolved: '2.0.0' },
  };

  it('resolves catalogs inside workspaces', async () => {
    const { dependencies, workspace } = await setup({
      workspaces: {
        packages: ['packages/*'],
        catalog: { '@minecraft/server': '2.3.0' },
        catalogs: { mc: { '@minecraft/server-ui': '2.0.0' } },
      },
    });
    expect(workspace).toEqual({ type: 'bun', path: path.join(root, 'package.json') });
    expect(dependencies).toEqual(expected);
  });

  it('resolves catalogs at the top level', async () => {
    const { dependencies, workspace } = await setup({
      workspaces: ['packages/*'],
      catalog: { '@minecraft/server': '2.3.0' },
      catalogs: { mc: { '@minecraft/server-ui': '2.0.0' } },
    });
    expect(workspace?.type).toBe('bun');
    expect(dependencies).toEqual(expected);
  });

  it('resolves the default catalog from catalogs.default', async () => {
    const { dependencies } = await setup({
      workspaces: ['packages/*'],
      catalogs: { default: { '@minecraft/server': '2.3.0' } },
    });
    expect(dependencies['@minecraft/server']?.resolved).toBe('2.3.0');
    expect(dependencies['@minecraft/server-ui']?.resolved).toBeUndefined();
  });
});
