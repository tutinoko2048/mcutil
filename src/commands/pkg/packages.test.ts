import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { categorizeVersion, PACKAGES, parseMinecraftRelease } from './packages';
import { findPackageVersion, getCommonMinecraftReleases } from './sort';
import { getInstalledBulkPackages, updateManifestDependency } from './index';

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
      await updateManifestDependency(cwd, PACKAGES[0], '2.9.0');
      await updateManifestDependency(cwd, PACKAGES[1], '2.11.0-beta.1.26.50-preview.27');
      await updateManifestDependency(cwd, PACKAGES[5], '1.0.0-preview');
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
