/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { projectBasePath } from '../core/support/BasePath.js';

function writeEnvFile(envPath, content) {
  // the file holds secrets so it is created private and tightened when it already exists
  if (fs.existsSync(envPath)) fs.chmodSync(envPath, 0o600);
  fs.writeFileSync(envPath, content, { mode: 0o600 });
  fs.chmodSync(envPath, 0o600);
}

function stripSurroundingQuotes(value) {
  if (value.length >= 2) {
    const first = value[0];
    if ((first === '"' || first === "'") && value[value.length - 1] === first) {
      return value.slice(1, -1);
    }
  }
  return value;
}

function setAppKeyLine(content, key) {
  // the first APP_KEY line is replaced and later duplicates are dropped because the env loader lets the last one win
  const lines = content.split('\n');
  const out = [];
  let seen = false;
  for (const line of lines) {
    if (/^(?:export[ \t]+)?APP_KEY[ \t]*=/.test(line)) {
      if (seen) continue;
      seen = true;
      out.push(`APP_KEY=${key}`);
    } else {
      out.push(line);
    }
  }
  if (!seen) {
    if (out.length > 0 && out[out.length - 1] !== '') out.push('');
    out.push(`APP_KEY=${key}`, '');
  }
  return out.join('\n');
}

export function ensureAppKey(targetDir) {
  const envPath = path.join(targetDir, '.env');
  const envExamplePath = path.join(targetDir, '.env.example');

  if (!fs.existsSync(envPath)) {
    if (fs.existsSync(envExamplePath)) {
      fs.copyFileSync(envExamplePath, envPath);
      fs.chmodSync(envPath, 0o600);
    } else {
      writeEnvFile(envPath, '');
    }
  }

  const envContent = fs.readFileSync(envPath, 'utf8');
  const matches = [...envContent.matchAll(/^(?:export[ \t]+)?APP_KEY[ \t]*=[ \t]*("[^"]*"|'[^']*'|\S*)/gm)];
  if (matches.length > 0) {
    // the env loader lets the last duplicate win so the last match is the effective key, even when it is empty
    const existing = stripSurroundingQuotes(matches[matches.length - 1][1]);
    if (existing) {
      fs.chmodSync(envPath, 0o600);
      return { key: existing, generated: false };
    }
  }

  const key = crypto.randomBytes(32).toString('hex');
  writeEnvFile(envPath, setAppKeyLine(envContent, key));
  return { key, generated: true };
}

export function forceAppKey(targetDir = projectBasePath()) {
  const key = crypto.randomBytes(32).toString('hex');
  const envPath = path.join(targetDir, '.env');

  if (!fs.existsSync(envPath)) {
    writeEnvFile(envPath, `APP_KEY=${key}\n`);
    return { key, generated: true };
  }

  const envContent = fs.readFileSync(envPath, 'utf8');
  writeEnvFile(envPath, setAppKeyLine(envContent, key));
  return { key, generated: true };
}
