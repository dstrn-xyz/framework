/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_RS = path.join(__dirname, '..', 'core', 'native', 'plugins', 'storage', 'Plugin.rs');
const HOST_RS = path.join(__dirname, '..', 'runtimes', 'desktop', 'src-tauri', 'src', 'storage.rs');
const AUTH_PLUGIN_RS = path.join(__dirname, '..', 'core', 'native', 'plugins', 'auth', 'Plugin.rs');
const AUTH_HOST_RS = path.join(__dirname, '..', 'runtimes', 'desktop', 'src-tauri', 'src', 'auth.rs');

function read(p) {
  return fs.readFileSync(p, 'utf8');
}

describe('desktop storage atomic writes and corrupt backup', () => {
  const rs = read(PLUGIN_RS);

  it('save_storage does not write the target file directly', () => {
    assert.ok(!/std::fs::write\(\s*storage_path\(\)/.test(rs),
      'save_storage must not truncate the live storage file in place');
    assert.ok(!/std::fs::write\(\s*path\s*,/.test(rs),
      'save_storage must not write through to the resolved target path');
  });

  it('save_storage stages beside the target and renames over it', () => {
    assert.ok(/format!\("\{\}\.tmp",\s*path\.display\(\)\)/.test(rs),
      'tmp file must sit beside the target so rename stays on one filesystem');
    assert.ok(/std::fs::rename\(&tmp,\s*path\)/.test(rs),
      'save_storage must rename the staged tmp file over the target');
  });

  it('save_storage syncs the staged file before renaming', () => {
    const syncAt = rs.indexOf('sync_all()');
    const renameAt = rs.indexOf('std::fs::rename(&tmp, path)');
    assert.ok(syncAt >= 0, 'staged file must be synced before rename');
    assert.ok(renameAt > syncAt, 'sync_all must precede the rename');
  });

  it('a failed save removes the staged tmp file and leaves the target untouched', () => {
    assert.ok(/if result\.is_err\(\)\s*\{\s*let _ = std::fs::remove_file\(&tmp\);/.test(rs),
      'tmp cleanup must run only on the error branch; the target is never touched on failure');
  });

  it('a successful save syncs the parent directory after the rename', () => {
    assert.ok(/sync_parent\(path\)/.test(rs),
      'rename durability needs the parent dir sync after a successful save');
  });

  it('parse failure backs the corrupt file up instead of proceeding empty in place', () => {
    assert.ok(/Err\(_\)\s*=>\s*backup_corrupt\(path\)/.test(rs),
      'serde parse failure must route to backup_corrupt');
    assert.ok(/\.corrupt-/.test(rs),
      'backup name must carry a .corrupt- suffix');
    assert.ok(/std::fs::rename\(path,\s*&backup\)/.test(rs),
      'backup must rename the corrupt file aside, preserving its bytes');
  });

  it('non-missing read errors also back up instead of proceeding empty in place', () => {
    const branches = rs.match(/Err\(_\)\s*=>\s*backup_corrupt\(path\)/g) ?? [];
    assert.ok(branches.length >= 2,
      'both the parse-failure branch and the generic read-error branch must route to backup_corrupt');
  });

  it('a missing storage file starts empty without a backup', () => {
    assert.ok(/ErrorKind::NotFound\s*=>\s*\{\}/.test(rs),
      'first-run absence must not be treated as corruption');
  });

  it('the desktop host copy stays byte-identical to the plugin source', () => {
    assert.equal(read(HOST_RS), rs,
      'runtimes/desktop host storage.rs is spliced from Plugin.rs verbatim; drift reintroduces the non atomic write in template builds');
  });
});

describe('desktop auth empty session id rejection', () => {
  const rs = read(AUTH_PLUGIN_RS);
  const branchStart = rs.indexOf('"setSession"');
  const branchEnd = rs.indexOf('"getSession"', branchStart);
  const branch = branchStart >= 0 && branchEnd > branchStart ? rs.slice(branchStart, branchEnd) : '';

  it('setSession rejects an empty id before storing anything', () => {
    assert.ok(branch.length > 0, 'setSession branch must exist');
    assert.ok(/id\.is_empty\(\)/.test(branch),
      'desktop setSession must reject empty ids like android and ios');
    assert.ok(/make_error\("auth: invalid session id"\)/.test(branch),
      'rejection must surface the auth invalid session id error');
    assert.ok(branch.indexOf('id.is_empty()') < branch.indexOf('map.insert'),
      'the empty check must run before the session id is stored');
  });

  it('documents the desktop plaintext session limitation next to the code', () => {
    assert.ok(/known limitation: session ids persist in plaintext/.test(rs),
      'desktop auth header must state the plaintext limitation');
  });

  it('the desktop host auth copy stays byte-identical to the plugin source', () => {
    assert.equal(read(AUTH_HOST_RS), rs,
      'runtimes/desktop host auth.rs is spliced from Plugin.rs verbatim; drift reintroduces empty-id acceptance in template builds');
  });
});
