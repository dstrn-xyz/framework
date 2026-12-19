/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import child_process from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const platform = process.platform;
const arch = process.arch;
const abi = process.versions.modules;
const targetFile = path.join(__dirname, `dfws_${platform}_${arch}_${abi}.node`);

const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const TOTAL_DOWNLOAD_TIMEOUT_MS = 120000;

function hasExpectedShape(mod) {
  const appConstructor = mod?.App || mod?.default?.App;
  const sslAppConstructor = mod?.SSLApp || mod?.default?.SSLApp;
  return typeof appConstructor === 'function' && typeof sslAppConstructor === 'function';
}

const pkgFile = path.join(repoRoot, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
const version = pkg.version;
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error(`invalid framework version in package.json: ${version}`);
}
const releaseTag = `v${version}`;
const repository = 'dstrn-xyz/binaries';
const assetName = `dfws_${platform}_${arch}_${abi}.node`;
const url = `https://github.com/${repository}/releases/download/${releaseTag}/${assetName}`;

const supportedPlatforms = ['darwin', 'linux', 'win32'];
const supportedArch = ['arm64', 'x64'];
const isSupportedTarget = supportedPlatforms.includes(platform) && supportedArch.includes(arch) && (platform !== 'win32' || arch === 'x64');
if (!isSupportedTarget) {
  console.log(`[native] platform ${platform}-${arch} is not supported by the dfw transport (supported: darwin arm64/x64, linux arm64/x64, win32 x64 only), falling back to http transport`);
  process.exit(0);
}

let manifestHash;
if (fs.existsSync(targetFile)) {
  try {
    if (fs.statSync(targetFile).size > 10000) {
      // hash verify before require so an unverified pre-existing binary is never executed
      manifestHash = await fetchExpectedHash();
      let verified = true;
      if (manifestHash) {
        const actualHash = await sha256OfFile(targetFile);
        verified = actualHash === manifestHash;
        if (!verified) {
          console.warn(`[native] WARNING: pre-existing addon sha256 mismatch (expected ${manifestHash} got ${actualHash}); discarding and re-downloading`);
        }
      }
      if (verified) {
        const existing = require(targetFile);
        if (!hasExpectedShape(existing)) {
          throw new Error('existing addon does not export expected App and SSLApp constructors');
        }
        console.log(`[native] addon present at ${path.basename(targetFile)}`);
        process.exit(0);
      }
      fs.unlinkSync(targetFile);
    } else {
      fs.unlinkSync(targetFile);
    }
  } catch {
    try { fs.unlinkSync(targetFile); } catch { }
  }
}
console.log(`[native] fetching ${assetName} from ${repository}@${releaseTag}`);

async function downloadTo(downloadUrl, dest) {
  const tempFile = `${dest}.tmp.${process.pid}.${Date.now()}`;
  return new Promise((resolve, reject) => {
    const inactivityTimeoutMs = 15000;
    const totalTimeoutMs = TOTAL_DOWNLOAD_TIMEOUT_MS;
    let finished = false;
    let fileStream = null;
    let activeReq = null;
    let activityTimer = null;
    let totalTimer = null;
    let bytesReceived = 0;

    const cleanup = () => {
      if (activeReq) {
        try { activeReq.destroy(); } catch (e) { }
      }
      if (fileStream) {
        try { fileStream.destroy(); } catch (e) { }
      }
      try {
        if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
      } catch (e) { }
    };

    const resetActivityTimer = () => {
      clearTimeout(activityTimer);
      activityTimer = setTimeout(() => {
        fail(new Error('download socket inactive for ' + inactivityTimeoutMs + 'ms'));
      }, inactivityTimeoutMs);
    };

    const fail = (err) => {
      clearTimeout(activityTimer);
      clearTimeout(totalTimer);
      if (finished) return;
      finished = true;
      cleanup();
      reject(err);
    };

    resetActivityTimer();
    totalTimer = setTimeout(() => {
      fail(new Error('download exceeded total deadline ' + totalTimeoutMs + 'ms'));
    }, totalTimeoutMs);

    const doFetch = (u, redirects = 0) => {
      if (redirects > 5) {
        return fail(new Error('too many redirects'));
      }
      let parsedUrl;
      let client;
      try {
        parsedUrl = new URL(u);
        if (parsedUrl.protocol !== 'https:') {
          return fail(new Error(`unsupported protocol ${parsedUrl.protocol}, only https is allowed`));
        }
        client = https;
      } catch (err) {
        return fail(err);
      }

      let req;
      try {
        req = client.get(parsedUrl, { headers: { 'User-Agent': 'dframework/native fetch' } }, (res) => {
          activeReq = req;
          resetActivityTimer();
          if (res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307 || res.statusCode === 308) {
            const loc = res.headers.location;
            res.resume();
            if (!loc) {
              return fail(new Error('redirect missing location header'));
            }
            try {
              const nextUrl = new URL(loc, parsedUrl).href;
              return doFetch(nextUrl, redirects + 1);
            } catch (urlErr) {
              return fail(urlErr);
            }
          }
          if (res.statusCode !== 200) {
            res.resume();
            return fail(new Error('http status ' + res.statusCode));
          }
          const declaredLength = parseInt(res.headers['content-length'] || '', 10);
          if (Number.isFinite(declaredLength) && declaredLength > MAX_DOWNLOAD_BYTES) {
            res.resume();
            return fail(new Error(`download exceeds maximum size ${MAX_DOWNLOAD_BYTES} bytes`));
          }
          fileStream = fs.createWriteStream(tempFile);
          res.on('data', (chunk) => {
            bytesReceived += chunk.length;
            if (bytesReceived > MAX_DOWNLOAD_BYTES) {
              fail(new Error(`download exceeds maximum size ${MAX_DOWNLOAD_BYTES} bytes`));
              return;
            }
            resetActivityTimer();
          });
          res.on('error', fail);
          fileStream.on('error', fail);
          fileStream.on('finish', () => {
            fileStream.close((err) => {
              if (err) return fail(err);
              clearTimeout(activityTimer);
              clearTimeout(totalTimer);
              if (finished) return;
              finished = true;
              try {
                fs.renameSync(tempFile, dest);
                resolve();
              } catch (renameErr) {
                cleanup();
                reject(renameErr);
              }
            });
          });
          res.pipe(fileStream);
        });
        activeReq = req;
      } catch (err) {
        return fail(err);
      }
      req.on('error', fail);
    };
    doFetch(downloadUrl);
  });
}

async function fetchExpectedHash() {
  const manifestUrl = `https://github.com/${repository}/releases/download/${releaseTag}/SHA256SUMS.txt`;
  let text;
  try {
    const res = await fetch(manifestUrl, {
      headers: { 'User-Agent': 'dframework/native fetch' },
      redirect: 'follow',
      signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) {
      console.warn(`[native] WARNING: integrity manifest not found (http ${res.status}) at ${manifestUrl}; continuing without sha256 verification`);
      return null;
    }
    text = await res.text();
  } catch (err) {
    console.warn(`[native] WARNING: integrity manifest could not be fetched (${err.message}); continuing without sha256 verification`);
    return null;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (match && match[2].trim().split('/').pop() === assetName) {
      return match[1].toLowerCase();
    }
  }
  console.warn(`[native] WARNING: integrity manifest has no entry for ${assetName}; continuing without sha256 verification`);
  return null;
}

function sha256OfFile(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function trySourceBuild() {
  const candidate = path.resolve(repoRoot, '..', 'dframework-binaries');
  if (!fs.existsSync(candidate) || !fs.existsSync(path.join(candidate, 'addon.cpp'))) {
    console.log('[native] dframework binaries source tree not found at ' + candidate);
    return false;
  }
  console.log('[native] building from local dframework binaries source');
  const r = child_process.spawnSync(process.execPath, [path.join(candidate, 'src', 'install.mjs')], {
    stdio: 'inherit',
    cwd: candidate,
    env: process.env,
  });
  if (r.status !== 0) {
    console.log('[native] source build failed');
    return false;
  }
  const builtFromSrc = path.join(candidate, 'dist', `dfws_${platform}_${arch}_${abi}.node`);
  if (fs.existsSync(builtFromSrc)) {
    fs.copyFileSync(builtFromSrc, targetFile);
    console.log(`[native] installed from source build ${path.basename(targetFile)}`);
    return true;
  }
  return false;
}

let ok = false;
try {
  await fsp.mkdir(__dirname, { recursive: true });
  const expectedHash = manifestHash !== undefined ? manifestHash : await fetchExpectedHash();
  await downloadTo(url, targetFile);
  const stat = fs.statSync(targetFile);
  if (stat.size < 10000) {
    throw new Error(`downloaded binary too small (${stat.size} bytes)`);
  }
  if (stat.size > MAX_DOWNLOAD_BYTES) {
    throw new Error(`downloaded binary too large (${stat.size} bytes)`);
  }
  if (expectedHash) {
    const actualHash = await sha256OfFile(targetFile);
    if (actualHash !== expectedHash) {
      throw new Error(`sha256 mismatch for ${assetName}: expected ${expectedHash} got ${actualHash}`);
    }
  }
  const downloaded = require(targetFile);
  if (!hasExpectedShape(downloaded)) {
    throw new Error(`downloaded addon ${assetName} does not export expected App and SSLApp constructors`);
  }
  console.log(`[native] installed ${assetName}`);
  ok = true;
} catch (err) {
  try {
    if (fs.existsSync(targetFile)) fs.unlinkSync(targetFile);
  } catch (e) { }
  console.log(`[native] fetch failed ${err.message}`);
  console.log('[native] trying source build');
  if (trySourceBuild()) {
    ok = true;
  } else {
    console.warn('\n======================================================================');
    console.warn('[dframework] WARNING: native transport addon could not be installed.');
    console.warn('[dframework] the framework will fall back to node http transport.');
    console.warn('[dframework] performance will be reduced compared to the native dfws engine.');
    console.warn('[dframework] to compile from source in monorepo, run: npm run build inside dframework-binaries');
    console.warn('======================================================================\n');
  }
}

process.exit(0);