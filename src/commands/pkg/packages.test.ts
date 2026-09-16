import { describe, expect, it } from 'vite-plus/test';
import { categorizeVersion, parseMinecraftRelease } from './packages';
import { findPackageVersion, getCommonMinecraftReleases } from './sort';

describe('Minecraft package releases', () => {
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
