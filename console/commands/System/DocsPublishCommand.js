/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';
import { projectBasePath } from '../../../core/support/BasePath.js';
import TemplateManager from '../../TemplateManager.js';
import path from 'path';
import fs from 'fs';
import version from '../../../core/Version.js';

const DOCS_REPO = 'https://github.com/dstrn-xyz/docs';
const DOCS_MARKER = '.dframework-docs-complete';

function hasDocumentationEntries(dir) {
  try {
    return fs.readdirSync(dir).some(n => n !== DOCS_MARKER);
  } catch {
    return false;
  }
}

function hasValidDocsMarker(dir) {
  try {
    const lines = fs.readFileSync(path.join(dir, DOCS_MARKER), 'utf8').split(/\r?\n/);
    return lines.length >= 2 && lines[1].startsWith('https://');
  } catch {
    return false;
  }
}
export default class DocsPublishCommand extends Command {
  get signature() {
    return 'docs:publish {--force : refresh documentation even if the folder already exists}';
  }

  get description() {
    return 'publish framework documentation into the current project';
  }

  get group() {
    return 'system';
  }

  async handle(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: ['force'] });
    const force = Boolean(options.force);

    const targetDir = projectBasePath();
    const dest = path.join(targetDir, 'documentation');

    try {
      for (const entry of fs.readdirSync(targetDir)) {
        if (!entry.startsWith('.documentation-backup-') && !entry.startsWith('.documentation-staging-')) continue;
        const full = path.join(targetDir, entry);
        try {
          if (Date.now() - fs.statSync(full).mtimeMs > 3600000) {
            fs.rmSync(full, { recursive: true, force: true });
          }
        } catch { }
      }
    } catch { }

    if (fs.existsSync(dest) && !force) {
      if (hasValidDocsMarker(dest)) {
        this.warn('documentation folder already exists in the project');
        return 0;
      }
      this.warn('documentation folder exists but the publish is incomplete, use --force to refresh it');
      return 1;
    }

    const currentVersion = version();

    const archiveUrls = [
      `${DOCS_REPO}/archive/refs/tags/v${currentVersion}.zip`,
      `${DOCS_REPO}/archive/refs/heads/main.zip`
    ];

    this.header('publishing documentation');
    const stagingDir = path.join(targetDir, `.documentation-staging-${process.pid}-${Date.now()}`);
    let downloaded = false;
    let chosenUrl = null;

    for (const archiveUrl of archiveUrls) {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
        await TemplateManager.downloadAndExtractRepo(archiveUrl, stagingDir, {
          tempPrefix: 'dframework-docs-',
          ignored: new Set(['.git']),
          logMessages: {
            downloading: 'downloading documentation',
            extracting: 'extracting documentation',
            copying: 'copying documentation'
          },
          logger: (msg) => this.log(`  ${this.colors.content_d}${msg}${this.colors.reset}`)
        });
        if (!hasDocumentationEntries(stagingDir)) {
          throw new Error('documentation archive is empty');
        }
        downloaded = true;
        chosenUrl = archiveUrl;
        break;
      } catch (err) {
        this.warn(`failed to download documentation from ${archiveUrl}: ${err.message}`);
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }
    }

    if (!downloaded) {
      this.completionError('failed to download framework documentation');
      return 1;
    }

    this.info(`using documentation archive ${chosenUrl}`);

    try {
      if (!hasDocumentationEntries(stagingDir)) {
        throw new Error('documentation staging is empty');
      }
      fs.writeFileSync(path.join(stagingDir, DOCS_MARKER), `${currentVersion}\n${chosenUrl}\n`, 'utf8');

      if (!force && fs.existsSync(dest)) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
        this.warn('documentation folder appeared while downloading, aborting publish');
        return 1;
      }

      if (force && fs.existsSync(dest)) {
        const backupDir = path.join(targetDir, `.documentation-backup-${process.pid}-${Date.now()}`);
        TemplateManager.replaceDirectoryByRename(stagingDir, dest, {
          backupDir,
          onBackupMoved: (backup) => {
            try {
              const now = new Date();
              fs.utimesSync(backup, now, now);
            } catch { }
          },
          onRestoreFailed: (backup) => {
            this.warn(`failed to restore previous documentation folder, backup kept at ${backup}`);
          },
          onBackupRemoveFailed: (backup) => {
            this.warn(`failed to remove backup documentation folder ${backup}`);
          }
        });
      } else {
        fs.renameSync(stagingDir, dest);
      }
    } catch (err) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      this.completionError(`failed to publish documentation: ${err.message}`);
      return 1;
    }

    this.item('documentation files', 'ok', { tag: '[published]' });
    this.completion('documentation published');
    return 0;
  }
}
