import { define } from 'gunshi';
import inquirer, { DistinctQuestion } from 'inquirer';
import fs from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';
import { x } from 'tinyexec';
import { detectPackageManager, installPackage } from '@antfu/install-pkg';
import {
  applyEdits,
  findNodeAtLocation,
  modify,
  Node,
  parse as parseJsonc,
  ParseError,
  parseTree,
  printParseErrorCode,
} from 'jsonc-parser';
import {
  compareVersion,
  fetchPackageVersions,
  findPackageVersion,
  getCommonMinecraftReleases,
} from './sort';
import {
  BULK_PACKAGES,
  categorizeVersion,
  PackageInfo,
  PACKAGES,
  ReleaseChannel,
} from './packages';
import { Dependency, formatDependency, loadProject, Project, Workspace } from './project';

type Dependencies = Project['dependencies'];

export function getInstalledBulkPackages(dependencies: Dependencies): PackageInfo[] {
  return BULK_PACKAGES.filter((pkg) => dependencies[pkg.name]);
}

/** Category of the current version, or undefined when it cannot be told (e.g. not in catalog). */
export function getCurrentCategory(
  pkg: PackageInfo,
  dep: Dependency | undefined,
): string | undefined {
  const specifier = dep?.resolved;
  if (!specifier) return undefined;
  const version =
    semver.valid(specifier) ??
    (semver.validRange(specifier) ? semver.minVersion(specifier)?.version : undefined);
  if (!version) return undefined;
  try {
    return (pkg.categorize ?? categorizeVersion)(version);
  } catch {
    return undefined;
  }
}

async function promptForPackage(
  dependencies: Dependencies,
): Promise<PackageInfo | 'all' | 'multiple' | null> {
  const installedBulkPackages = getInstalledBulkPackages(dependencies);
  const choices = PACKAGES.map((pkg) => ({
    name: `${pkg.name} (current: ${formatDependency(dependencies[pkg.name])})`,
    value: pkg,
  }));

  const questions: DistinctQuestion<{ target: PackageInfo | 'all' | 'multiple' }>[] = [
    {
      name: 'target',
      type: 'select',
      message: 'Select package:',
      choices: [
        { name: 'Select multiple packages', value: 'multiple' as const },
        ...(installedBulkPackages.length
          ? [{ name: 'All installed packages', value: 'all' as const }]
          : []),
        ...choices,
      ],
    },
  ];

  const { target } = await inquirer.prompt<{ target: PackageInfo | 'all' | 'multiple' }>(questions);
  return target ?? null;
}

async function promptForBulkPackages(dependencies: Dependencies): Promise<PackageInfo[]> {
  const { selected } = await inquirer.prompt<{ selected: PackageInfo[] }>([
    {
      name: 'selected',
      type: 'checkbox',
      message: 'Select packages to update:',
      choices: BULK_PACKAGES.map((pkg) => ({
        name: `${pkg.name} (current: ${formatDependency(dependencies[pkg.name])})`,
        value: pkg,
        checked: dependencies[pkg.name] !== undefined,
      })),
      validate: (value: PackageInfo[]) => value.length > 0 || 'Select at least one package.',
    },
  ]);
  return selected;
}

async function promptForCategory(
  pkg: PackageInfo,
  grouped: Partial<Record<string, string[]>>,
  currentCategory?: string,
): Promise<string> {
  const choices = pkg.categories
    .filter((category) => grouped[category]?.length)
    .map((category) => {
      const latest = grouped[category]?.[0] ?? '-';
      return { name: `${category} (latest: ${latest})`, value: category };
    });

  const defaultValue =
    currentCategory && choices.some((choice) => choice.value === currentCategory)
      ? currentCategory
      : undefined;

  const question: DistinctQuestion<{ category: string }> = {
    name: 'category',
    type: 'select',
    message: `Select release category for ${pkg.name}:`,
    choices,
    ...(defaultValue ? { default: defaultValue } : {}),
  };

  const questions: DistinctQuestion<{ category: string }>[] = [question];

  const { category } = await inquirer.prompt<{ category: string }>(questions);
  return category;
}

async function promptForBulkChannel(
  grouped: Partial<Record<ReleaseChannel, string[]>>,
): Promise<ReleaseChannel> {
  const choices = (['stable', 'preview'] as const)
    .filter((channel) => grouped[channel]?.length)
    .map((channel) => ({
      name: `${channel} (latest: ${grouped[channel]?.[0]})`,
      value: channel,
    }));

  const { channel } = await inquirer.prompt<{ channel: ReleaseChannel }>([
    {
      name: 'channel',
      type: 'select',
      message: 'Select release channel for all packages:',
      choices,
    },
  ]);
  return channel;
}

async function promptForVersion(pkgName: string, versions: string[]): Promise<string> {
  const questions: DistinctQuestion<{ version: string }>[] = [
    {
      name: 'version',
      type: 'select',
      message: `Select version for ${pkgName}:`,
      choices: versions.map((version) => ({ name: version, value: version })),
      pageSize: 6,
      loop: false,
    },
  ];

  const { version } = await inquirer.prompt<{ version: string }>(questions);
  return version;
}

async function getPackageVersions(pkg: PackageInfo): Promise<string[]> {
  const versions = await fetchPackageVersions(pkg.name);
  return pkg.exclude ? versions.filter((version) => !pkg.exclude!(version)) : versions;
}

type InstallEntry = { pkg: PackageInfo; version: string };

/**
 * Resolves `--manifest`, which may name the file or its folder; a given path must exist.
 * Without it, manifest.json in the current folder is used if there is one.
 */
export async function resolveManifest(cwd: string, option?: string): Promise<string> {
  if (option === undefined) return path.join(cwd, 'manifest.json');

  let manifestPath = path.resolve(cwd, option);
  try {
    if ((await fs.stat(manifestPath)).isDirectory()) {
      manifestPath = path.join(manifestPath, 'manifest.json');
      await fs.access(manifestPath);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Manifest not found: ${manifestPath}`);
    }
    throw error;
  }
  return manifestPath;
}

const isScriptModule = ({ pkg }: InstallEntry) => pkg.name !== '@minecraft/vanilla-data';

type ManifestDependency = { module_name?: unknown };

/** Parses manifest.json, which may have comments, and returns its dependencies. */
function parseManifestDependencies(text: string, manifestPath: string): ManifestDependency[] {
  const errors: ParseError[] = [];
  const manifest = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length) {
    const { error, offset } = errors[0];
    const line = text.slice(0, offset).split('\n').length;
    throw new Error(
      `Invalid manifest: ${manifestPath} (${printParseErrorCode(error)} at line ${line})`,
    );
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`Invalid manifest: ${manifestPath}`);
  }
  const { dependencies } = manifest as { dependencies?: unknown };
  if (dependencies !== undefined && !Array.isArray(dependencies)) {
    throw new Error(`Invalid manifest dependencies: ${manifestPath}`);
  }
  return (dependencies ?? []) as ManifestDependency[];
}

/**
 * Reads and checks manifest.json before installing, so that a broken one stops the update before
 * anything changes. Returns undefined when the file does not exist.
 */
export async function readManifest(manifestPath: string): Promise<string | undefined> {
  let text: string;
  try {
    text = await fs.readFile(manifestPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  parseManifestDependencies(text, manifestPath);
  return text;
}

/** Indentation unit and line ending of the file, used for the entries that are added. */
type Layout = { unit: string; eol: string };

function detectLayout(text: string): Layout {
  return {
    unit: text.match(/^([ \t]+)\S/m)?.[1] ?? '  ',
    eol: text.includes('\r\n') ? '\r\n' : '\n',
  };
}

/** Leading whitespace of the line that has `offset`. */
function lineIndent(text: string, offset: number): string {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  return text.slice(lineStart).match(/^[ \t]*/)![0];
}

/** Whitespace before `offset` on its line, or undefined when something else comes first. */
function indentBefore(text: string, offset: number): string | undefined {
  const before = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
  return /^[ \t]*$/.test(before) ? before : undefined;
}

/**
 * Appends an array item or object property to `container`, laid out like the members already in
 * it. jsonc-parser's `modify` can insert one too, but it reformats the line before the insertion,
 * so a one-line member such as `"version": [1, 0, 0]` would be spread over several lines.
 */
function appendMember(
  text: string,
  container: Node,
  member: (format: (value: unknown) => string) => string,
  { unit, eol }: Layout,
): string {
  const formatAt = (indent: string) => (value: unknown) =>
    JSON.stringify(value, null, unit).replaceAll('\n', eol + indent);

  const last = container.children?.at(-1);
  if (last) {
    const end = last.offset + last.length;
    const indent = indentBefore(text, last.offset);
    // Members written on one line, such as `[{ ... }]`, get the new one on that line too.
    const added =
      indent === undefined
        ? ` ${member((value) => JSON.stringify(value))}`
        : `${eol}${indent}${member(formatAt(indent))}`;
    return `${text.slice(0, end)},${added}${text.slice(end)}`;
  }

  const outer = lineIndent(text, container.offset);
  const inner = `${eol}${outer}${unit}${member(formatAt(outer + unit))}${eol}${outer}`;
  const close = container.offset + container.length - 1;
  return text.slice(0, container.offset + 1) + inner + text.slice(close);
}

/**
 * Sets the Script API modules in the dependencies of manifest.json, changing only those values
 * and keeping the rest of the text, comments and formatting included. Prereleases become `"beta"`.
 */
export function setManifestDependencies(
  text: string,
  entries: InstallEntry[],
  manifestPath = 'manifest.json',
): string {
  const layout = detectLayout(text);
  for (const { pkg, version } of entries.filter(isScriptModule)) {
    const parsed = semver.parse(version);
    if (!parsed) throw new Error(`Invalid package version: ${version}`);
    const manifestVersion = parsed.prerelease.length ? 'beta' : parsed.version;

    const dependencies = parseManifestDependencies(text, manifestPath);
    const indexes = dependencies.flatMap((dependency, index) =>
      dependency?.module_name === pkg.name ? [index] : [],
    );
    if (indexes.length) {
      const edits = indexes.flatMap((index) =>
        modify(text, ['dependencies', index, 'version'], manifestVersion, {}),
      );
      text = applyEdits(text, edits);
      continue;
    }

    const dependency = { module_name: pkg.name, version: manifestVersion };
    const root = parseTree(text, [], { allowTrailingComma: true })!;
    const array = findNodeAtLocation(root, ['dependencies']);
    text = array
      ? appendMember(text, array, (format) => format(dependency), layout)
      : appendMember(text, root, (format) => `"dependencies": ${format([dependency])}`, layout);
  }
  return text;
}

/** Writes the modules into manifest.json read by `readManifest`, or says it was not found. */
async function updateManifest(
  manifestPath: string,
  text: string | undefined,
  entries: InstallEntry[],
): Promise<void> {
  if (!entries.some(isScriptModule)) return;
  if (text === undefined) {
    console.log(
      `${manifestPath} was not found, so its dependencies were not updated. ` +
        'Use --manifest <path> to point to the manifest.json of your behavior pack.',
    );
    return;
  }
  const updated = setManifestDependencies(text, entries, manifestPath);
  if (updated === text) return;
  await fs.writeFile(manifestPath, updated);
  console.log(`Updated dependencies in ${manifestPath}`);
}

type YamlWorkspace = Extract<Workspace, { type: 'pnpm' | 'yarn' }>;

/**
 * Writes the versions into the catalogs of pnpm-workspace.yaml or .yarnrc.yml, keeping comments
 * and anchors. Returns whether the file content changed.
 */
export function applyCatalogVersions(
  workspace: YamlWorkspace,
  dependencies: Dependencies,
  entries: InstallEntry[],
): boolean {
  for (const { pkg, version } of entries) {
    workspace.yaml.setPackage(dependencies[pkg.name]!.catalog!, pkg.name, version);
  }
  return workspace.yaml.hasChanged();
}

function logCatalogUpdate(
  workspace: Workspace,
  dependencies: Dependencies,
  entries: InstallEntry[],
): void {
  console.log(`Updating catalogs in ${workspace.path}:`);
  for (const { pkg, version } of entries) {
    console.log(`  ${pkg.name}@${version} (${dependencies[pkg.name]!.specifier})`);
  }
  console.log('Other workspace packages using these catalog entries are updated as well.');
}

// pnpm and yarn cannot update catalogs from the CLI, so the YAML is written first and installed
// with one `pnpm install` / `yarn install`. Like `pnpm add`, the change is kept when installing
// fails: the package manager may have already updated the lockfile and node_modules by then.
async function installYamlCatalogEntries(
  entries: InstallEntry[],
  workspace: YamlWorkspace,
  dependencies: Dependencies,
): Promise<void> {
  if (!applyCatalogVersions(workspace, dependencies, entries)) return;

  await fs.writeFile(workspace.path, workspace.yaml.toString());
  logCatalogUpdate(workspace, dependencies, entries);
  await x(workspace.type, ['install'], {
    nodeOptions: { cwd: path.dirname(workspace.path), stdio: 'inherit' },
    throwOnError: true,
  });
}

// The peerDependencies of some beta packages leave out the beta @minecraft/server they are
// released with (server-ui and server-gametest list it). pnpm only warns; npm stops with ERESOLVE.
const NPM_PEER_HINT = `
If npm stopped with ERESOLVE over the peer dependency on @minecraft/server:
  Some beta packages, such as @minecraft/server-net and @minecraft/server-admin, do not accept
  a beta @minecraft/server in their peerDependencies, and npm refuses to install them together.
  To install anyway, add "legacy-peer-deps=true" to .npmrc, or use pnpm, which only warns.
`;

// Catalog entries in YAML are installed with one `install`. The rest go through `installPackage`
// in one call per group and dependency type, so packages are not left at mismatched versions.
async function install(
  entries: InstallEntry[],
  project: Project,
  manifestPath: string,
): Promise<void> {
  const { cwd, dependencies, workspace } = project;
  const manifest = entries.some(isScriptModule) ? await readManifest(manifestPath) : undefined;
  const isCatalog = ({ pkg }: InstallEntry) => dependencies[pkg.name]?.catalog !== undefined;
  const catalogEntries = entries.filter(isCatalog);
  const groups = [
    { entries: entries.filter((entry) => !isCatalog(entry)), additionalArgs: ['-E'] },
  ];

  if (catalogEntries.length) {
    if (!workspace) throw new Error('Catalogs were not loaded.');
    if (workspace.type === 'bun') {
      logCatalogUpdate(workspace, dependencies, catalogEntries);
      // `bun add --catalog` updates the catalog each package refers to and keeps `catalog:` in
      // package.json. Without it, bun replaces `catalog:` with the version.
      groups.push({ entries: catalogEntries, additionalArgs: ['-E', '--catalog'] });
    } else {
      await installYamlCatalogEntries(catalogEntries, workspace, dependencies);
    }
  }

  try {
    for (const { entries: groupEntries, additionalArgs } of groups) {
      for (const dev of [true, false]) {
        const specs = groupEntries
          .filter(({ pkg }) => pkg.dev === dev)
          .map(({ pkg, version }) => `${pkg.name}@${version}`);
        if (!specs.length) continue;
        await installPackage(specs, { silent: false, cwd, dev, additionalArgs });
      }
    }
  } catch (error) {
    // installPackage falls back to npm when it detects no package manager.
    const agent = ((await detectPackageManager(cwd)) ?? 'npm').split('@')[0];
    if (agent === 'npm') console.error(NPM_PEER_HINT);
    throw error;
  }
  await updateManifest(manifestPath, manifest, entries);
}

export type LatestCategory = 'stable-beta' | 'preview-beta';

/**
 * Picks the installed packages named by `patterns`: package names, or globs with `*` such as
 * `@minecraft/server-*`. Each pattern has to match at least one of them.
 */
export function selectPackages(installed: PackageInfo[], patterns: string[]): PackageInfo[] {
  const selected = new Set<PackageInfo>();
  for (const pattern of patterns) {
    const regex = new RegExp(`^${pattern.split('*').map(RegExp.escape).join('.*')}$`);
    const matched = installed.filter((pkg) => regex.test(pkg.name));
    if (!matched.length) {
      const note = regex.test('@minecraft/vanilla-data')
        ? ' @minecraft/vanilla-data can be updated only on its own, without arguments.'
        : '';
      throw new Error(`No installed Minecraft package matches ${pattern}.${note}`);
    }
    for (const pkg of matched) selected.add(pkg);
  }
  return installed.filter((pkg) => selected.has(pkg));
}

/**
 * Splits packages into those on a prerelease (beta, preview or rc) and the rest, so that
 * `--latest` without package names leaves packages on a release, or of unknown version, alone.
 */
export function splitByCurrentCategory(
  packages: PackageInfo[],
  dependencies: Dependencies,
): { prerelease: PackageInfo[]; skipped: { pkg: PackageInfo; category?: string }[] } {
  const prerelease: PackageInfo[] = [];
  const skipped: { pkg: PackageInfo; category?: string }[] = [];
  for (const pkg of packages) {
    const category = getCurrentCategory(pkg, dependencies[pkg.name]);
    if (category && category !== 'release') prerelease.push(pkg);
    else skipped.push({ pkg, category });
  }
  return { prerelease, skipped };
}

/** With `latest`, updates to the newest common release of that category without prompting. */
async function runBulkPkgFlow(
  project: Project,
  manifestPath: string,
  selected: PackageInfo[],
  latest?: LatestCategory,
): Promise<void> {
  const packages = await Promise.all(
    selected.map(async (pkg) => {
      const versions = await getPackageVersions(pkg);
      return {
        pkg,
        versions: latest ? versions.filter((v) => categorizeVersion(v) === latest) : versions,
      };
    }),
  );
  const releases = getCommonMinecraftReleases(packages.map(({ versions }) => versions));
  if (!releases.length) throw new Error('No common Minecraft releases found.');

  const grouped: Partial<Record<ReleaseChannel, string[]>> = {};
  for (const release of releases) {
    (grouped[release.channel] ??= []).push(release.version);
  }

  let release: string;
  if (latest) {
    const newest = grouped[latest === 'stable-beta' ? 'stable' : 'preview']?.[0];
    if (!newest) throw new Error(`No common ${latest} Minecraft release found.`);
    release = newest;
  } else {
    const channel = await promptForBulkChannel(grouped);
    release = await promptForVersion('all packages', grouped[channel] ?? []);
  }

  const entries = packages.map(({ pkg, versions }) => {
    const version = findPackageVersion(versions, release);
    if (!version) throw new Error(`${pkg.name} does not provide ${release}`);
    return { pkg, version };
  });
  await install(entries, project, manifestPath);
}

export interface PkgOptions {
  latest?: LatestCategory;
  /** Installed packages to update: names or `*` globs. */
  packages?: string[];
  /** Path to manifest.json or the folder that has it. */
  manifest?: string;
}

export async function runPkgFlow({
  latest,
  packages = [],
  manifest,
}: PkgOptions = {}): Promise<void> {
  const cwd = process.cwd();
  try {
    const project = await loadProject(cwd);
    const manifestPath = await resolveManifest(cwd, manifest);
    const { dependencies } = project;

    // Named packages are updated whatever version they are on now.
    if (packages.length) {
      const selected = selectPackages(getInstalledBulkPackages(dependencies), packages);
      await runBulkPkgFlow(project, manifestPath, selected, latest);
      return;
    }

    if (latest) {
      const installed = getInstalledBulkPackages(dependencies);
      if (!installed.length) throw new Error('No Minecraft packages are installed.');
      const { prerelease, skipped } = splitByCurrentCategory(installed, dependencies);
      for (const { pkg, category } of skipped) {
        const reason = category ? 'is on a release' : 'has a version that cannot be read';
        console.log(
          `Skipping ${pkg.name} (current: ${formatDependency(dependencies[pkg.name])}): it ${reason}. ` +
            `Name it to update it anyway: mcutil pkg --latest ${latest} ${pkg.name}`,
        );
      }
      if (!prerelease.length) {
        throw new Error(
          'No installed Minecraft package is on a beta. Name the packages to update.',
        );
      }
      await runBulkPkgFlow(project, manifestPath, prerelease, latest);
      return;
    }

    const target = await promptForPackage(dependencies);
    if (!target) {
      console.log('No package selected.');
      return;
    }

    if (target === 'all') {
      await runBulkPkgFlow(project, manifestPath, getInstalledBulkPackages(dependencies));
      return;
    }

    if (target === 'multiple') {
      await runBulkPkgFlow(project, manifestPath, await promptForBulkPackages(dependencies));
      return;
    }

    const currentCategory = getCurrentCategory(target, dependencies[target.name]);

    const versions = await getPackageVersions(target);

    const grouped = Object.groupBy(versions, target.categorize ?? categorizeVersion);
    for (const group of Object.values(grouped)) {
      group?.sort(compareVersion).reverse();
    }

    const category = await promptForCategory(target, grouped, currentCategory);
    const selectedGroup = grouped[category] ?? [];
    const selectedVersion = await promptForVersion(target.name, selectedGroup);

    await install([{ pkg: target, version: selectedVersion }], project, manifestPath);
  } catch (error: any) {
    if (error.name === 'ExitPromptError') {
      console.log('Installation cancelled.');
      process.exit(0);
    }
    throw error;
  }
}

export const pkgCommand = define({
  name: 'pkg',
  description: 'Install Minecraft type definition packages',
  args: {
    packages: {
      type: 'positional',
      multiple: true,
      required: false,
      description:
        'Installed packages to update together, by name or glob (e.g. "@minecraft/*"), whatever version they are on now',
    },
    latest: {
      type: 'enum',
      choices: ['stable-beta', 'preview-beta'] as const,
      description:
        'Update to the newest common beta for stable or preview Minecraft without prompts. Without package names, only packages on a beta are updated',
    },
    manifest: {
      type: 'string',
      description: 'Path to manifest.json, or its folder, to update (default: ./manifest.json)',
    },
  },
  run: (ctx) =>
    runPkgFlow({
      latest: ctx.values.latest,
      packages: ctx.values.packages,
      manifest: ctx.values.manifest,
    }),
});
