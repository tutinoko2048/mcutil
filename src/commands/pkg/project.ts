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

/** Where the catalogs are defined. */
export type Workspace =
  | { type: 'pnpm'; /** pnpm-workspace.yaml */ path: string; yaml: PnpmWorkspaceYaml }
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

/** Finds the nearest pnpm-workspace.yaml, or root package.json with `workspaces` (bun). */
async function findWorkspace(
  cwd: string,
): Promise<{ workspace: Workspace; catalogs: Catalogs } | undefined> {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const yamlPath = path.join(dir, 'pnpm-workspace.yaml');
    const content = await readFileIfExists(yamlPath);
    if (content !== undefined) {
      const yaml = parsePnpmWorkspaceYaml(content);
      return { workspace: { type: 'pnpm', path: yamlPath, yaml }, catalogs: yaml.toJSON() ?? {} };
    }

    const pkgJson = await readPackageJson(dir);
    if (pkgJson?.workspaces) {
      const { workspaces } = pkgJson;
      const nested = Array.isArray(workspaces) ? {} : workspaces;
      return {
        workspace: { type: 'bun', path: path.join(dir, 'package.json') },
        catalogs: {
          catalog: nested.catalog ?? pkgJson.catalog,
          catalogs: nested.catalogs ?? pkgJson.catalogs,
        },
      };
    }

    if (path.dirname(dir) === dir) return undefined;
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

  const found = await findWorkspace(cwd);
  if (!found) {
    const [name, { specifier }] = catalogDependencies[0];
    throw new Error(
      `${name} uses "${specifier}", but neither pnpm-workspace.yaml nor a package.json with workspaces was found.`,
    );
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
