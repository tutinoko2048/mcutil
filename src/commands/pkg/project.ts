import fs from 'node:fs/promises';
import path from 'node:path';
import { parsePnpmWorkspaceYaml, PnpmWorkspaceYaml } from 'pnpm-workspace-yaml';
import { PACKAGES } from './packages';

type PackageJson = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

export interface Dependency {
  /** Specifier written in package.json, e.g. `2.3.0`, `^2.0.0` or `catalog:mc`. */
  specifier: string;
  /** Catalog name when the specifier is `catalog:` (`default`) or `catalog:<name>`. */
  catalog?: string;
  /** Specifier the dependency resolves to: the catalog value, or `specifier` itself. */
  resolved?: string;
}

export interface Workspace {
  path: string;
  yaml: PnpmWorkspaceYaml;
}

export interface Project {
  cwd: string;
  /** Minecraft packages found in package.json, keyed by package name. */
  dependencies: Record<string, Dependency>;
  /** Present when a dependency uses a pnpm catalog. */
  workspace?: Workspace;
}

export function parseCatalogName(specifier: string): string | undefined {
  if (!specifier.startsWith('catalog:')) return undefined;
  return specifier.slice('catalog:'.length).trim() || 'default';
}

async function findWorkspaceYaml(cwd: string): Promise<string | undefined> {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'pnpm-workspace.yaml');
    try {
      await fs.access(file);
      return file;
    } catch {}
    if (path.dirname(dir) === dir) return undefined;
  }
}

export async function loadProject(cwd: string): Promise<Project> {
  const pkgJson = JSON.parse(
    await fs.readFile(path.join(cwd, 'package.json'), 'utf8'),
  ) as PackageJson;

  const dependencies: Record<string, Dependency> = {};
  for (const { name } of PACKAGES) {
    const specifier = pkgJson.dependencies?.[name] ?? pkgJson.devDependencies?.[name];
    if (specifier === undefined) continue;
    const catalog = parseCatalogName(specifier);
    dependencies[name] = catalog ? { specifier, catalog } : { specifier, resolved: specifier };
  }

  const catalogDependencies = Object.entries(dependencies).filter(([, dep]) => dep.catalog);
  if (!catalogDependencies.length) return { cwd, dependencies };

  const workspacePath = await findWorkspaceYaml(cwd);
  if (!workspacePath) {
    const [name, { specifier }] = catalogDependencies[0];
    throw new Error(`${name} uses "${specifier}", but no pnpm-workspace.yaml was found.`);
  }
  const yaml = parsePnpmWorkspaceYaml(await fs.readFile(workspacePath, 'utf8'));
  const { catalog: defaultCatalog, catalogs } = yaml.toJSON() ?? {};
  for (const [name, dep] of catalogDependencies) {
    dep.resolved =
      dep.catalog === 'default'
        ? (defaultCatalog?.[name] ?? catalogs?.default?.[name])
        : catalogs?.[dep.catalog!]?.[name];
  }

  return { cwd, dependencies, workspace: { path: workspacePath, yaml } };
}

/** Label for the current version, e.g. `2.3.0` or `2.3.0 (catalog:mc)`. */
export function formatDependency(dep: Dependency | undefined): string {
  if (!dep) return '-';
  if (!dep.catalog) return dep.specifier;
  return `${dep.resolved ?? 'not in catalog'} (${dep.specifier})`;
}
