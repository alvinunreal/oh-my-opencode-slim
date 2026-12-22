import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { findOwnedPackageJson } from './package-root';

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-package-root-'));
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function writeManifest(content: string): string {
  const manifestPath = path.join(tempDir, 'package.json');
  fs.writeFileSync(manifestPath, content);
  fs.mkdirSync(path.join(tempDir, 'dist'), { recursive: true });
  return manifestPath;
}

describe('findOwnedPackageJson', () => {
  test('finds the owned manifest above the running file', () => {
    const manifestPath = writeManifest(
      JSON.stringify({ name: 'oh-my-opencode-slim', version: '1.2.3' }),
    );

    expect(
      findOwnedPackageJson(
        path.join(tempDir, 'dist', 'index.js'),
        'oh-my-opencode-slim',
      ),
    ).toEqual({ path: manifestPath, version: '1.2.3' });
  });

  test('finds the owned manifest when it starts with a UTF-8 BOM', () => {
    const manifestPath = writeManifest(
      `\uFEFF${JSON.stringify({
        name: 'oh-my-opencode-slim',
        version: '1.2.3',
      })}`,
    );

    expect(
      findOwnedPackageJson(
        path.join(tempDir, 'dist', 'index.js'),
        'oh-my-opencode-slim',
      ),
    ).toEqual({ path: manifestPath, version: '1.2.3' });
  });

  test('steps over a manifest belonging to another package', () => {
    writeManifest(JSON.stringify({ name: 'someone-else', version: '9.9.9' }));

    expect(
      findOwnedPackageJson(
        path.join(tempDir, 'dist', 'index.js'),
        'oh-my-opencode-slim',
      ),
    ).toBeNull();
  });
});
