import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { categorizeVersion, PACKAGES, parseMinecraftRelease } from './packages';
import { findPackageVersion, getCommonMinecraftReleases } from './sort';
import {
  getInstalledBulkPackages,
  resolveManifest,
  selectPackages,
  splitByCurrentCategory,
  updateManifestDependencies,
} from './index';

const pkgByName = (name: string) => PACKAGES.find((pkg) => pkg.name === name)!;

describe('package selection', () => {
  const installed = ['@minecraft/server', '@minecraft/server-ui', '@minecraft/server-net'].map(
    pkgByName,
  );

  it('selects installed packages by name or glob, in package order', () => {
    const names = (patterns: string[]) =>
      selectPackages(installed, patterns).map((pkg) => pkg.name);
    expect(names(['@minecraft/server-net', '@minecraft/server'])).toEqual([
      '@minecraft/server',
      '@minecraft/server-net',
    ]);
    expect(names(['@minecraft/server-*'])).toEqual([
      '@minecraft/server-ui',
      '@minecraft/server-net',
    ]);
    expect(names(['@minecraft/*', '@minecraft/server'])).toEqual([
      '@minecraft/server',
      '@minecraft/server-ui',
      '@minecraft/server-net',
    ]);
  });

  it('rejects patterns that match no installed package', () => {
    expect(() => selectPackages(installed, ['@minecraft/server-admin'])).toThrow(
      'No installed Minecraft package matches @minecraft/server-admin.',
    );
    expect(() => selectPackages(installed, ['@minecraft/vanilla-data'])).toThrow('only on its own');
    // `.` is not a wildcard
    expect(() => selectPackages(installed, ['@minecraft/server.ui'])).toThrow();
  });

  it('leaves packages on a release or of unknown version out of --latest', () => {
    const { prerelease, skipped } = splitByCurrentCategory(
      [...installed, pkgByName('@minecraft/server-admin')],
      {
        '@minecraft/server': { specifier: '2.12.0', resolved: '2.12.0' },
        '@minecraft/server-ui': {
          specifier: '^2.1.0-beta.1.26.71-stable',
          resolved: '^2.1.0-beta.1.26.71-stable',
        },
        '@minecraft/server-net': {
          specifier: 'catalog:',
          catalog: 'default',
          resolved: '1.0.0-beta.1.26.80-preview.20',
        },
        '@minecraft/server-admin': { specifier: 'catalog:mc', catalog: 'mc' },
      },
    );
    expect(prerelease.map((pkg) => pkg.name)).toEqual([
      '@minecraft/server-ui',
      '@minecraft/server-net',
    ]);
    expect(skipped.map(({ pkg, category }) => [pkg.name, category])).toEqual([
      ['@minecraft/server', 'release'],
      ['@minecraft/server-admin', undefined],
    ]);
  });
});

describe('manifest location', () => {
  it('defaults to manifest.json in the current folder and accepts a file or its folder', async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-pkg-test-'));
    try {
      const packDir = path.join(cwd, 'pack');
      await fs.mkdir(packDir);
      await fs.writeFile(path.join(packDir, 'manifest.json'), '{}');

      expect(await resolveManifest(cwd)).toBe(path.join(cwd, 'manifest.json'));
      const expected = path.join(packDir, 'manifest.json');
      expect(await resolveManifest(cwd, 'pack')).toBe(expected);
      expect(await resolveManifest(cwd, 'pack/manifest.json')).toBe(expected);
      await expect(resolveManifest(cwd, 'missing.json')).rejects.toThrow('Manifest not found');
      await expect(resolveManifest(cwd, '.')).rejects.toThrow('Manifest not found');
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });

  it('reports a missing manifest and skips when only vanilla-data changes', async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-pkg-test-'));
    try {
      const manifestPath = path.join(cwd, 'manifest.json');
      expect(
        await updateManifestDependencies(manifestPath, [{ pkg: PACKAGES[0], version: '2.9.0' }]),
      ).toBe('not-found');
      expect(
        await updateManifestDependencies(manifestPath, [
          { pkg: pkgByName('@minecraft/vanilla-data'), version: '1.0.0' },
        ]),
      ).toBe('skipped');
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });
});

describe('Minecraft package releases', () => {
  it('defaults bulk selection to installed packages and excludes vanilla-data', () => {
    expect(
      getInstalledBulkPackages({
        '@minecraft/server': { specifier: '2.0.0', resolved: '2.0.0' },
        '@minecraft/vanilla-data': { specifier: '1.0.0', resolved: '1.0.0' },
      }).map((pkg) => pkg.name),
    ).toEqual(['@minecraft/server']);
  });

  it('maps selected package versions into manifest dependencies', async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-pkg-test-'));
    try {
      const manifestPath = path.join(cwd, 'manifest.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          dependencies: [
            { module_name: '@minecraft/server', version: 'beta' },
            { uuid: 'pack-id', version: [1, 0, 0] },
          ],
        }),
      );
      const result = await updateManifestDependencies(manifestPath, [
        { pkg: PACKAGES[0], version: '2.9.0' },
        { pkg: PACKAGES[1], version: '2.11.0-beta.1.26.50-preview.27' },
        { pkg: PACKAGES[5], version: '1.0.0-preview' },
      ]);
      expect(result).toBe('updated');
      expect(JSON.parse(await fs.readFile(manifestPath, 'utf8')).dependencies).toEqual([
        { module_name: '@minecraft/server', version: '2.9.0' },
        { uuid: 'pack-id', version: [1, 0, 0] },
        { module_name: '@minecraft/server-ui', version: 'beta' },
      ]);
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });
  it('parses stable and preview suffixes', () => {
    expect(parseMinecraftRelease('2.10.0-beta.1.26.44-stable')).toEqual({
      version: '1.26.44-stable',
      channel: 'stable',
    });
    expect(parseMinecraftRelease('2.11.0-beta.1.26.50-preview.27')).toEqual({
      version: '1.26.50-preview.27',
      channel: 'preview',
    });
    expect(parseMinecraftRelease('2.9.0')).toBeNull();
    expect(categorizeVersion('2.9.0')).toBe('release');
  });

  it('keeps only exact releases shared by every package', () => {
    const versions = [
      [
        '2.10.0-beta.1.26.44-stable',
        '2.11.0-beta.1.26.50-preview.27',
        '2.11.0-beta.1.26.50-preview.26',
      ],
      ['2.2.0-beta.1.26.44-stable', '2.3.0-beta.1.26.50-preview.27'],
      ['1.0.0-beta.1.26.44-stable', '1.0.0-beta.1.26.50-preview.27'],
    ];

    expect(getCommonMinecraftReleases(versions).map((release) => release.version)).toEqual([
      '1.26.50-preview.27',
      '1.26.44-stable',
    ]);
    expect(findPackageVersion(versions[0], '1.26.50-preview.27')).toBe(
      '2.11.0-beta.1.26.50-preview.27',
    );
  });
});
