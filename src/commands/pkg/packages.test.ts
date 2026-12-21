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
  readManifest,
  setManifestDependencies,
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

  it('reads a manifest with comments, and stops on a broken one or a missing file', async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'mcutil-pkg-test-'));
    try {
      const manifestPath = path.join(cwd, 'manifest.json');
      expect(await readManifest(manifestPath)).toBeUndefined();

      const text = '{\n  // comment\n  "dependencies": [],\n}\n';
      await fs.writeFile(manifestPath, text);
      expect(await readManifest(manifestPath)).toBe(text);

      await fs.writeFile(manifestPath, '{\n  "dependencies": [\n    { "version" "beta" }\n  ]\n}');
      await expect(readManifest(manifestPath)).rejects.toThrow('ColonExpected at line 3');
      await fs.writeFile(manifestPath, '{ "dependencies": {} }');
      await expect(readManifest(manifestPath)).rejects.toThrow('Invalid manifest dependencies');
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

  it('changes only the module versions in manifest.json and keeps the rest as written', () => {
    const text = [
      '{',
      '  // pack header',
      '  "header": { "version": [1, 0, 0] },',
      '  "dependencies": [',
      '    { "module_name": "@minecraft/server", "version": "beta" },',
      '    { "uuid": "pack-id", "version": [1, 0, 0] }',
      '  ]',
      '}',
      '',
    ].join('\r\n');
    const updated = setManifestDependencies(text, [
      { pkg: PACKAGES[0], version: '2.9.0' },
      { pkg: PACKAGES[1], version: '2.11.0-beta.1.26.50-preview.27' },
      { pkg: pkgByName('@minecraft/vanilla-data'), version: '1.0.0-preview' },
    ]);
    expect(updated).toBe(
      [
        '{',
        '  // pack header',
        '  "header": { "version": [1, 0, 0] },',
        '  "dependencies": [',
        '    { "module_name": "@minecraft/server", "version": "2.9.0" },',
        '    { "uuid": "pack-id", "version": [1, 0, 0] },',
        '    {',
        '      "module_name": "@minecraft/server-ui",',
        '      "version": "beta"',
        '    }',
        '  ]',
        '}',
        '',
      ].join('\r\n'),
    );
  });

  it('adds a module to an empty, one-line or trailing-comma dependency list', () => {
    const add = (text: string) =>
      setManifestDependencies(text, [{ pkg: PACKAGES[0], version: '2.9.0' }]);
    expect(add('{\n  "dependencies": []\n}\n')).toBe(
      '{\n  "dependencies": [\n    {\n      "module_name": "@minecraft/server",\n      "version": "2.9.0"\n    }\n  ]\n}\n',
    );
    expect(add('{ "dependencies": [{ "uuid": "a" }] }')).toBe(
      '{ "dependencies": [{ "uuid": "a" }, {"module_name":"@minecraft/server","version":"2.9.0"}] }',
    );
    expect(add('{\n  "dependencies": [\n    { "uuid": "a" },\n  ],\n}\n')).toBe(
      '{\n  "dependencies": [\n    { "uuid": "a" },\n    {\n      "module_name": "@minecraft/server",\n      "version": "2.9.0"\n    },\n  ],\n}\n',
    );
  });

  it('adds dependencies with the indentation of the file when there are none', () => {
    const updated = setManifestDependencies('{\n\t"format_version": 2\n}\n', [
      { pkg: PACKAGES[0], version: '2.9.0' },
    ]);
    expect(updated).toBe(
      '{\n\t"format_version": 2,\n\t"dependencies": [\n\t\t{\n\t\t\t"module_name": "@minecraft/server",\n\t\t\t"version": "2.9.0"\n\t\t}\n\t]\n}\n',
    );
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
