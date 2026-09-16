import { Command } from 'commander';
import inquirer, { DistinctQuestion } from 'inquirer';
import fs from 'node:fs/promises';
import path from 'node:path';
import { installPackage } from '@antfu/install-pkg';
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

type PackageJson = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

async function readPackageJson(cwd: string): Promise<PackageJson> {
  const pkgPath = path.join(cwd, 'package.json');
  const raw = await fs.readFile(pkgPath, 'utf8');
  return JSON.parse(raw) as PackageJson;
}

function getCurrentVersion(pkgJson: PackageJson, name: string): string | null {
  return pkgJson.dependencies?.[name] ?? pkgJson.devDependencies?.[name] ?? null;
}

export function getInstalledBulkPackages(pkgJson: PackageJson): PackageInfo[] {
  return BULK_PACKAGES.filter((pkg) => getCurrentVersion(pkgJson, pkg.name) !== null);
}

async function promptForPackage(pkgJson: PackageJson): Promise<PackageInfo | 'all' | null> {
  const installedBulkPackages = getInstalledBulkPackages(pkgJson);
  const choices = PACKAGES.map((pkg) => {
    const current = getCurrentVersion(pkgJson, pkg.name);
    const label = current ? `${pkg.name} (current: ${current})` : `${pkg.name} (current: -)`;
    return { name: label, value: pkg };
  });

  const questions: DistinctQuestion<{ target: PackageInfo | 'all' }>[] = [
    {
      name: 'target',
      type: 'select',
      message: 'Select package:',
      choices: [
        ...(installedBulkPackages.length
          ? [{ name: 'All installed packages', value: 'all' as const }]
          : []),
        ...choices,
      ],
    },
  ];

  const { target } = await inquirer.prompt<{ target: PackageInfo | 'all' }>(questions);
  return target ?? null;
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

async function install(pkg: PackageInfo, version: string, cwd: string): Promise<void> {
  await installPackage(`${pkg.name}@${version}`, {
    silent: false,
    cwd,
    dev: pkg.dev,
    additionalArgs: ['-E'],
  });
}

async function runBulkPkgFlow(cwd: string, pkgJson: PackageJson): Promise<void> {
  const installedBulkPackages = getInstalledBulkPackages(pkgJson);
  const packages = await Promise.all(
    installedBulkPackages.map(async (pkg) => ({ pkg, versions: await getPackageVersions(pkg) })),
  );
  const releases = getCommonMinecraftReleases(packages.map(({ versions }) => versions));
  if (!releases.length) throw new Error('No common Minecraft releases found.');

  const grouped: Partial<Record<ReleaseChannel, string[]>> = {};
  for (const release of releases) {
    (grouped[release.channel] ??= []).push(release.version);
  }

  const channel = await promptForBulkChannel(grouped);
  const release = await promptForVersion('all packages', grouped[channel] ?? []);

  for (const { pkg, versions } of packages) {
    const version = findPackageVersion(versions, release);
    if (!version) throw new Error(`${pkg.name} does not provide ${release}`);
    await install(pkg, version, cwd);
  }
}

export async function runPkgFlow(): Promise<void> {
  const cwd = process.cwd();
  try {
    const pkgJson = await readPackageJson(cwd);

    const target = await promptForPackage(pkgJson);
    if (!target) {
      console.log('No package selected.');
      return;
    }

    if (target === 'all') {
      await runBulkPkgFlow(cwd, pkgJson);
      return;
    }

    const currentVersion = getCurrentVersion(pkgJson, target.name);
    const currentCategory = currentVersion
      ? (target.categorize?.(currentVersion) ?? categorizeVersion(currentVersion))
      : undefined;

    const versions = await getPackageVersions(target);

    const grouped = Object.groupBy(versions, target.categorize ?? categorizeVersion);
    for (const group of Object.values(grouped)) {
      group?.sort(compareVersion).reverse();
    }

    const category = await promptForCategory(target, grouped, currentCategory);
    const selectedGroup = grouped[category] ?? [];
    const selectedVersion = await promptForVersion(target.name, selectedGroup);

    await install(target, selectedVersion, cwd);
  } catch (error: any) {
    if (error.name === 'ExitPromptError') {
      console.log('Installation cancelled.');
      process.exit(0);
    }

    console.error(error);
    process.exit(1);
  }
}

export function registerPkgCommand(program: Command): void {
  program
    .command('pkg')
    .description('Install Minecraft type definition packages')
    .action(runPkgFlow);
}
