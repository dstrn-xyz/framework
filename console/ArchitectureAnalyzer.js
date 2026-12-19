/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import Terminal from './Terminal.js';
import { walkDirSync, normalizeDotName, isCodeFile, stripCodeExtension } from '../core/support/InternalHelpers.js';
import { inferTableName } from '../core/support/Inflector.js';
import { lexJs } from '../core/support/Scanner.js';
import { getActiveApp, clearActiveApp } from '../core/support/RuntimeRegistry.js';
import { getRouterRoutes } from '../core/http/RouterState.js';
import { projectBasePath } from '../core/support/BasePath.js';

export default class ArchitectureAnalyzer {
  static #findNextStringLiteral(tokens, stringLiterals, start, limit) {
    const max = Math.min(start + limit, tokens.length);
    for (let j = start; j < max; j++) {
      if (stringLiterals.includes(tokens[j])) {
        return tokens[j];
      }
    }
    return null;
  }
  constructor(cwd = projectBasePath()) {
    this.cwd = cwd;
    this.nodes = new Map();
    this.edges = [];
    this.incomplete = false;
    this.loadErrors = [];
  }

  async analyze() {
    this.nodes.clear();
    this.edges = [];
    this.incomplete = false;
    this.loadErrors = [];

    const routesDir = path.join(this.cwd, 'routes');
    const socketsDir = path.join(this.cwd, 'sockets', 'wires');
    const controllersDir = path.join(this.cwd, 'controllers');
    const modelsDir = path.join(this.cwd, 'models');
    const middlewaresDir = path.join(this.cwd, 'middlewares');
    const jobsDir = path.join(this.cwd, 'jobs');

    await this.#scanAppDynamic(routesDir, socketsDir);
    
    this.#scanDirectory(jobsDir, 'Job');
    this.#scanDirectory(modelsDir, 'Model');
    this.#scanDirectory(controllersDir, 'Controller');
    this.#scanDirectory(middlewaresDir, 'Middleware');

    const scheduleFile = path.join(this.cwd, 'console', 'Schedule.js');
    if (fs.existsSync(scheduleFile)) {
      this.#scanScheduleFile(scheduleFile);
    }

    return {
      nodes: Array.from(this.nodes.values()),
      edges: this.edges,
      incomplete: this.incomplete,
      loadErrors: [...this.loadErrors]
    };
  }

  async #scanAppDynamic(routesDir, socketsDir) {
    const { default: App } = await import('../core/App.js');
    const app = new App({ enableWatcher: false });

    try {
      const filesToLoad = [
        ...walkDirSync(routesDir, { filter: full => isCodeFile(full) }),
        ...walkDirSync(socketsDir, { filter: full => isCodeFile(full) })
      ];

      for (const filePath of filesToLoad) {
        try {
          await import(`${pathToFileURL(filePath).href}?t=${Date.now()}`);
        } catch (err) {
          this.incomplete = true;
          this.loadErrors.push({ file: filePath, message: err.message });
          Terminal.warn(`failed to import ${filePath} for analysis: ${err.message}`);
        }
      }

      for (const r of getRouterRoutes(app.router)) {
        let routeName = `${r.method} ${r.pathPattern}`;
        if (r.name) routeName += ` (${r.name})`;
        
        const routeId = `Route:${routeName}`;
        this.nodes.set(routeId, { id: routeId, type: 'Route', name: routeName, file: 'virtual' });

        for (const h of r.handler) {
          if (typeof h !== 'string') continue;
          const [rawClass, methodName] = h.split('@');
          const className = normalizeDotName(rawClass);
          
          if (className.endsWith('Controller')) {
            const ctrlId = `Controller:${className}`;
            if (!this.nodes.has(ctrlId)) {
              this.nodes.set(ctrlId, { id: ctrlId, type: 'Controller', name: className, file: 'virtual' });
            }
            this.edges.push({ source: routeId, target: ctrlId, type: 'handles', method: methodName });
          } else if (className.endsWith('Middleware')) {
            const mwId = `Middleware:${className}`;
            if (!this.nodes.has(mwId)) {
              this.nodes.set(mwId, { id: mwId, type: 'Middleware', name: className, file: 'virtual' });
            }
            this.edges.push({ source: routeId, target: mwId, type: 'uses' });
          }
        }
      }

      for (const [wireName, w] of app.socketRouter.routes()) {
        const wireId = `SocketWire:${wireName}`;
        this.nodes.set(wireId, { id: wireId, type: 'SocketWire', name: wireName, file: 'virtual' });

        for (const mw of w.middleware) {
          if (typeof mw !== 'string') continue;
          const [rawClass] = mw.split('@');
          const className = normalizeDotName(rawClass);
          const mwId = `Middleware:${className}`;
          if (!this.nodes.has(mwId)) {
            this.nodes.set(mwId, { id: mwId, type: 'Middleware', name: className, file: 'virtual' });
          }
          this.edges.push({ source: wireId, target: mwId, type: 'uses' });
        }

        if (typeof w.handler === 'string') {
          const [rawClass, methodName] = w.handler.split('@');
          const className = normalizeDotName(rawClass);
          if (className.endsWith('Controller')) {
            const ctrlId = `Controller:${className}`;
            if (!this.nodes.has(ctrlId)) {
              this.nodes.set(ctrlId, { id: ctrlId, type: 'Controller', name: className, file: 'virtual' });
            }
            this.edges.push({ source: wireId, target: ctrlId, type: 'handles', method: methodName });
          }
        }
      }
    } finally {
      await app.close();
      if (getActiveApp() === app) {
        clearActiveApp();
      }
    }
  }

  #scanDirectory(baseDir, type) {
    if (!fs.existsSync(baseDir)) return;

    for (const filePath of walkDirSync(baseDir, { filter: full => isCodeFile(full) })) {
      this.#processFile(filePath, baseDir, type);
    }
  }

  #processFile(filePath, baseDir, type) {
    const rel = path.relative(baseDir, filePath);
    const name = normalizeDotName(stripCodeExtension(rel));
    const id = `${type}:${name}`;

    if (!this.nodes.has(id)) {
      this.nodes.set(id, { id, type, name, file: filePath });
    } else {
      this.nodes.get(id).file = filePath;
    }

    const code = fs.readFileSync(filePath, 'utf8');
    const { imports, tokens, stringLiterals } = lexJs(code);

    for (const imp of imports) {
      const basename = stripCodeExtension(path.basename(imp.source));
      let targetId = null;

      if (imp.source.startsWith('.')) {
        if (basename.endsWith('Controller')) {
          targetId = this.#resolveImportToNodeId(imp.source, filePath, path.join(this.cwd, 'controllers'), 'Controller');
        } else if (basename.endsWith('Middleware')) {
          targetId = this.#resolveImportToNodeId(imp.source, filePath, path.join(this.cwd, 'middlewares'), 'Middleware');
        } else if (basename.endsWith('Job')) {
          targetId = this.#resolveImportToNodeId(imp.source, filePath, path.join(this.cwd, 'jobs'), 'Job');
        } else if (/^[A-Z][A-Za-z0-9_]+$/.test(basename)) {
          targetId = this.#resolveImportToNodeId(imp.source, filePath, path.join(this.cwd, 'jobs'), 'Job')
            || this.#resolveImportToNodeId(imp.source, filePath, path.join(this.cwd, 'models'), 'Model');
        }
      } else {
        if (basename.endsWith('Controller')) {
          targetId = `Controller:${basename}`;
        } else if (basename.endsWith('Middleware')) {
          targetId = `Middleware:${basename}`;
        } else if (basename.endsWith('Job')) {
          targetId = `Job:${basename}`;
        } else if (/^[A-Z][A-Za-z0-9_]+$/.test(basename)) {
          targetId = `Model:${basename}`;
        }
      }

      if (targetId) {
        if (!this.nodes.has(targetId)) {
          const [nodeType, nodeName] = targetId.split(':');
          this.nodes.set(targetId, { id: targetId, type: nodeType, name: nodeName, file: 'virtual' });
        }
        this.edges.push({ source: id, target: targetId, type: 'depends' });
      }
    }

    if (type === 'Model') {
      let tableName = inferTableName(name);
      for (let i = 0; i < tokens.length - 2; i++) {
        if (tokens[i] === 'static' && tokens[i + 1] === 'table' && tokens[i + 2] === '=') {
          const literal = ArchitectureAnalyzer.#findNextStringLiteral(tokens, stringLiterals, i + 3, 3);
          if (literal) tableName = literal;
        }
      }
      const dbId = `DBTable:${tableName}`;
      if (!this.nodes.has(dbId)) {
        this.nodes.set(dbId, { id: dbId, type: 'DBTable', name: tableName });
      }
      this.edges.push({ source: id, target: dbId, type: 'maps_to' });
    }

    if (type === 'Controller') {
      for (let i = 0; i < tokens.length - 2; i++) {
        const isDbTable = (tokens[i] === 'DB' || tokens[i] === 'Database') && tokens[i + 1] === '.' && tokens[i + 2] === 'table';
        if (!isDbTable) continue;
        const tbl = ArchitectureAnalyzer.#findNextStringLiteral(tokens, stringLiterals, i + 3, 5);
        if (!tbl) continue;
        const dbId = `DBTable:${tbl}`;
        if (!this.nodes.has(dbId)) {
          this.nodes.set(dbId, { id: dbId, type: 'DBTable', name: tbl });
        }
        this.edges.push({ source: id, target: dbId, type: 'queries' });
      }
    }

    for (let i = 0; i < tokens.length - 2; i++) {
      const isJobDispatch = (tokens[i] === 'Job' || tokens[i] === 'Queue') && tokens[i + 1] === '.' && tokens[i + 2] === 'dispatch';
      if (!isJobDispatch) continue;
      const rawName = ArchitectureAnalyzer.#findNextStringLiteral(tokens, stringLiterals, i + 3, 5);
      if (!rawName) continue;
      const cleanName = stripCodeExtension(rawName);
      const candidateIds = [`Job:${cleanName}`, `Job:${cleanName}Job`];
      const matchedId = candidateIds.find(cid => this.nodes.has(cid)) || `Job:${cleanName}`;
      if (!this.nodes.has(matchedId)) {
        this.nodes.set(matchedId, { id: matchedId, type: 'Job', name: cleanName, file: 'virtual' });
      }
      this.edges.push({ source: id, target: matchedId, type: 'dispatches' });
    }
  }

  #resolveImportToNodeId(importSource, currentFilePath, baseDir, type) {
    if (!importSource.startsWith('.')) return null;

    const currentDir = path.dirname(currentFilePath);
    const resolvedPath = path.resolve(currentDir, importSource);

    if (resolvedPath !== baseDir && !resolvedPath.startsWith(baseDir + path.sep)) return null;

    const rel = path.relative(baseDir, resolvedPath);
    const name = normalizeDotName(stripCodeExtension(rel));
    return `${type}:${name}`;
  }

  static findUnreachableNodes(graph) {
    const visited = new Set();
    const edgesBySource = {};

    for (const edge of graph.edges) {
      if (!edgesBySource[edge.source]) edgesBySource[edge.source] = [];
      edgesBySource[edge.source].push(edge.target);
    }

    const roots = graph.nodes.filter(n => n.type === 'Route' || n.type === 'SocketWire' || n.type === 'ScheduledTask' || n.type === 'Command');
    const traverse = (nodeId) => {
      if (visited.has(nodeId)) return;
      visited.add(nodeId);
      const children = edgesBySource[nodeId] || [];
      for (const child of children) traverse(child);
    };

    for (const root of roots) traverse(root.id);

    return graph.nodes.filter(n => !visited.has(n.id) && n.type !== 'DBTable');
  }

  static isViolation(sourceType, targetType, edgeType = 'depends') {
    if (edgeType !== 'depends') return null;
    if (sourceType === 'Controller' && targetType === 'Controller') {
      return 'controllers may not depend on controllers';
    }
    if (sourceType === 'Model' && targetType === 'Controller') {
      return 'models may not depend on controllers';
    }
    if (sourceType === 'Middleware' && targetType === 'Controller') {
      return 'middlewares may not depend on controllers';
    }
    if (sourceType === 'Route' && targetType === 'Model') {
      return 'routes may not depend directly on models';
    }
    if (targetType === 'Job') {
      return 'jobs should not be imported';
    }
    return null;
  }

  #scanScheduleFile(filePath) {
    const code = fs.readFileSync(filePath, 'utf8');
    const { imports, stringLiterals } = lexJs(code);
    const scheduleId = 'ScheduledTask:console.Schedule';
    this.nodes.set(scheduleId, { id: scheduleId, type: 'ScheduledTask', name: 'Schedule', file: filePath });

    for (const imp of imports) {
      const basename = stripCodeExtension(path.basename(imp.source));
      if (basename.endsWith('Job')) {
        let jobId = this.#resolveImportToNodeId(imp.source, filePath, path.join(this.cwd, 'jobs'), 'Job');
        if (!jobId || !this.nodes.has(jobId)) {
          jobId = `Job:${basename}`;
        }
        if (this.nodes.has(jobId)) {
          this.edges.push({ source: scheduleId, target: jobId, type: 'schedules' });
        }
      } else if (basename.endsWith('Controller')) {
        let ctrlId = this.#resolveImportToNodeId(imp.source, filePath, path.join(this.cwd, 'controllers'), 'Controller');
        if (!ctrlId || !this.nodes.has(ctrlId)) {
          ctrlId = `Controller:${basename}`;
        }
        if (this.nodes.has(ctrlId)) {
          this.edges.push({ source: scheduleId, target: ctrlId, type: 'schedules' });
        }
      }
    }

    for (const str of stringLiterals) {
      const cleanName = normalizeDotName(str);
      const matchedJobId = `Job:${cleanName}`;
      if (this.nodes.has(matchedJobId)) {
        this.edges.push({ source: scheduleId, target: matchedJobId, type: 'schedules' });
      }
      const matchedCtrlId = `Controller:${cleanName}`;
      if (this.nodes.has(matchedCtrlId)) {
        this.edges.push({ source: scheduleId, target: matchedCtrlId, type: 'schedules' });
      }
    }
  }
}
