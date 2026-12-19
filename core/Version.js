import fs from 'fs';

let cachedVersion = null;

export const FRAMEWORK_BANNER = `/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */`;

/**
 * get the framework version from package.json
 * @returns {string} version string, read once and cached
 */
export default function version() {
  if (!cachedVersion) {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const candidate = pkg.version;
    if (typeof candidate !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(candidate)) {
      throw new Error(`invalid framework version in package.json: ${candidate}`);
    }
    cachedVersion = candidate;
  }
  return cachedVersion;
}

export { version };