import { detectPackageManager } from '@antfu/install-pkg';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parsePnpmWorkspaceYaml, PnpmWorkspaceYaml } from 'pnpm-workspace-yaml';
import { PACKAGES } from './packages';

type Catalogs = {
  catalog?: Record<string, string>;
  catalogs?: Record<string, Record<string, string>>;
};

type PackageJson = Catalogs & {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  /** Bun reads catalogs from here, or from the top level of the root package.json. */
  workspaces?: string[] | (Catalogs & { packages?: string[] });
};

export interface Dependency {
  /** Specifier written in package.json, e.g. `2.3.0`, `^2.0.0` or `catalog:mc`. */
  specifier: string;
  /** Catalog name when the specifier is `catalog:` (`default`) or `catalog:<name>`. */
  catalog?: string;
  /** Specifier the dependency resolves to: the catalog value, or `specifier` itself. */
  resolved?: string;
}

/** Where the catalogs are defined: YAML for pnpm and yarn, the root package.json for bun. */
export type Workspace =
  | {
      type: 'pnpm' | 'yarn';
      /** pnpm-workspace.yaml or .yarnrc.yml */
      path: string;
      yaml: PnpmWorkspaceYaml;
    }
  | { type: 'bun'; /** Root package.json */ path: string };

export interface Project {
  cwd: string;
  /** Minecraft packages found in package.json, keyed by package name. */
  dependencies: Record<string, Dependency>;
  /** Present when a dependency uses a catalog. */
  workspace?: Workspace;
}

export function parseCatalogName(specifier: string): string | undefined {
  if (!specifier.startsWith('catalog:')) return undefined;
  return specifier.slice('catalog:'.length).trim() || 'default';
}

async function readFileIfExists(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function readPackageJson(dir: string): Promise<PackageJson | undefined> {
  const content = await readFileIfExists(path.join(dir, 'package.json'));
  return content === undefined ? undefined : (JSON.parse(content) as PackageJson);
}

async function findUp(
  cwd: string,
  match: (dir: string) => Promise<boolean>,
): Promise<string | undefined> {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (await match(dir)) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}

/** Nearest directory whose package.json has `workspaces`. */
function findWorkspaceRoot(cwd: string): Promise<string | undefined> {
  return findUp(cwd, async (dir) => (await readPackageJson(dir))?.workspaces !== undefined);
}

async function loadYamlWorkspace(
  type: 'pnpm' | 'yarn',
  file: string,
): Promise<{ workspace: Workspace; catalogs: Catalogs }> {
  const content = await readFileIfExists(file);
  if (content === undefined) throw new Error(`${file} was not found.`);
  const yaml = parsePnpmWorkspaceYaml(content);
  return { workspace: { type, path: file, yaml }, catalogs: yaml.toJSON() ?? {} };
}

/**
 * Loads the catalogs of the package manager that `installPackage` also detects, from:
 * - pnpm: the nearest pnpm-workspace.yaml
 * - yarn: .yarnrc.yml next to the root package.json (not the one in the home directory)
 * - bun: `workspaces.catalog(s)` or top-level `catalog(s)` of the root package.json
 */
async function loadWorkspace(cwd: string): Promise<{ workspace: Workspace; catalogs: Catalogs }> {
  const agent = await detectPackageManager(cwd);
  const name = agent?.split('@')[0];
  switch (name) {
    case 'pnpm': {
      const isWorkspace = async (dir: string) =>
        (await readFileIfExists(path.join(dir, 'pnpm-workspace.yaml'))) !== undefined;
      const dir = await findUp(cwd, isWorkspace);
      if (!dir) throw new Error('pnpm-workspace.yaml was not found.');
      return loadYamlWorkspace('pnpm', path.join(dir, 'pnpm-workspace.yaml'));
    }
    case 'yarn': {
      const dir = (await findWorkspaceRoot(cwd)) ?? cwd;
      return loadYamlWorkspace('yarn', path.join(dir, '.yarnrc.yml'));
    }
    case 'bun': {
      const dir = await findWorkspaceRoot(cwd);
      const pkgJson = dir && (await readPackageJson(dir));
      if (!dir || !pkgJson) throw new Error('no package.json with workspaces was found.');
      const nested = Array.isArray(pkgJson.workspaces) ? {} : (pkgJson.workspaces ?? {});
      return {
        workspace: { type: 'bun', path: path.join(dir, 'package.json') },
        catalogs: {
          catalog: nested.catalog ?? pkgJson.catalog,
          catalogs: nested.catalogs ?? pkgJson.catalogs,
        },
      };
    }
    default:
      throw new Error(
        name ? `${name} does not support catalogs.` : 'the package manager could not be detected.',
      );
  }
}

export async function loadProject(cwd: string): Promise<Project> {
  const pkgJson = await readPackageJson(cwd);
  if (!pkgJson) throw new Error(`package.json was not found in ${cwd}`);

  const dependencies: Record<string, Dependency> = {};
  for (const { name } of PACKAGES) {
    const specifier = pkgJson.dependencies?.[name] ?? pkgJson.devDependencies?.[name];
    if (specifier === undefined) continue;
    const catalog = parseCatalogName(specifier);
    dependencies[name] = catalog ? { specifier, catalog } : { specifier, resolved: specifier };
  }

  const catalogDependencies = Object.entries(dependencies).filter(([, dep]) => dep.catalog);
  if (!catalogDependencies.length) return { cwd, dependencies };

  let found: Awaited<ReturnType<typeof loadWorkspace>>;
  try {
    found = await loadWorkspace(cwd);
  } catch (error) {
    const [name, { specifier }] = catalogDependencies[0];
    throw new Error(`${name} uses "${specifier}", but ${(error as Error).message}`);
  }
  const { catalog: defaultCatalog, catalogs } = found.catalogs;
  for (const [name, dep] of catalogDependencies) {
    dep.resolved =
      dep.catalog === 'default'
        ? (defaultCatalog?.[name] ?? catalogs?.default?.[name])
        : catalogs?.[dep.catalog!]?.[name];
  }

  return { cwd, dependencies, workspace: found.workspace };
}

/** Label for the current version, e.g. `2.3.0` or `2.3.0 (catalog:mc)`. */
export function formatDependency(dep: Dependency | undefined): string {
  if (!dep) return '-';
  if (!dep.catalog) return dep.specifier;
  return `${dep.resolved ?? 'not in catalog'} (${dep.specifier})`;
}
