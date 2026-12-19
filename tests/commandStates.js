/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 */

import ServeCommand, { SYM_PARSE_OPTIONS, SYM_CHECK_PORT_CONFLICT } from '../console/commands/ServeCommand.js';
import SimulateCommand, { SYM_INSTALL_ANDROID_APK } from '../console/commands/Native/SimulateCommand.js';
import TinkerCommand, { SYM_TINKER_EXTRACT_CODE, SYM_TINKER_BOOTSTRAP_APP, SYM_TINKER_PRELOAD_FRAMEWORK, SYM_TINKER_LOAD_MODELS_INTO_STATE, SYM_TINKER_COMPLETER } from '../console/commands/TinkerCommand.js';
import CertCommand, { SYM_CERT_OBTAIN, SYM_CERT_STATUS, SYM_CERT_ENSURE_LEGO, SYM_CERT_SYNC_LEGO_CERTS, SYM_CERT_VALIDATE_DOMAINS } from '../console/commands/System/CertCommand.js';
import DeployCommand, { SYM_DEPLOY_PARSE_ARGS, SYM_DEPLOY_MERGE_CADDYFILE, SYM_DEPLOY_SANITIZE_USER, SYM_DEPLOY_GENERATE_DIRECT_SERVICE, SYM_DEPLOY_RESOLVE_CLI_PATH } from '../console/commands/System/DeployCommand.js';

export const serveOps = (command) => ({
  parseOptions: (args) => command instanceof ServeCommand ? command[SYM_PARSE_OPTIONS](args) : null,
  checkPortConflict: (port) => command instanceof ServeCommand ? command[SYM_CHECK_PORT_CONFLICT](port) : null
});

export const simulateOps = (command) => ({
  installAndroidApk: (adbPath, deviceId, identifier, apk) =>
    command instanceof SimulateCommand ? command[SYM_INSTALL_ANDROID_APK](adbPath, deviceId, identifier, apk) : null
});

export const tinkerOps = (command) => ({
  extractCode: (args) => command instanceof TinkerCommand ? command[SYM_TINKER_EXTRACT_CODE](args) : null,
  bootstrapApp: () => command instanceof TinkerCommand ? command[SYM_TINKER_BOOTSTRAP_APP]() : null,
  preloadFramework: () => command instanceof TinkerCommand ? command[SYM_TINKER_PRELOAD_FRAMEWORK]() : null,
  loadModels: () => command instanceof TinkerCommand ? command[SYM_TINKER_LOAD_MODELS_INTO_STATE]() : null,
  completer: (line) => command instanceof TinkerCommand ? command[SYM_TINKER_COMPLETER](line) : null
});

export const certOps = (command) => ({
  status: (opts) => command instanceof CertCommand ? command[SYM_CERT_STATUS](opts) : null,
  obtain: (opts) => command instanceof CertCommand ? command[SYM_CERT_OBTAIN](opts) : Promise.resolve(false),
  ensureLego: (targetDir) => command instanceof CertCommand ? command[SYM_CERT_ENSURE_LEGO](targetDir) : null,
  syncLegoCerts: (certsDir, domains) => command instanceof CertCommand ? command[SYM_CERT_SYNC_LEGO_CERTS](certsDir, domains) : null,
  validateDomains: (domainOpt) => command instanceof CertCommand ? command[SYM_CERT_VALIDATE_DOMAINS](domainOpt) : null
});

export const deployOps = (command) => ({
  parseArgs: (args) => command instanceof DeployCommand ? command[SYM_DEPLOY_PARSE_ARGS](args) : null,
  mergeCaddyfile: (caddyPath, serviceName, newConfig) => command instanceof DeployCommand ? command[SYM_DEPLOY_MERGE_CADDYFILE](caddyPath, serviceName, newConfig) : null,
  sanitizeUser: (user) => command instanceof DeployCommand ? command[SYM_DEPLOY_SANITIZE_USER](user) : null,
  generateDirectService: (opts) => command instanceof DeployCommand ? command[SYM_DEPLOY_GENERATE_DIRECT_SERVICE](opts) : null,
  resolveCliPath: (targetDir, safeTarget) => command instanceof DeployCommand ? command[SYM_DEPLOY_RESOLVE_CLI_PATH](targetDir, safeTarget) : null
});
