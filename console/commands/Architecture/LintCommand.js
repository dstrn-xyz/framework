/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';
import ArchitectureAnalyzer from '../../ArchitectureAnalyzer.js';

export default class LintCommand extends Command {
  get signature() {
    return 'lint';
  }

  get description() {
    return 'detect invalid framework structure and architecture violations';
  }

  get group() {
    return 'architecture';
  }

  async handle() {
    const startTime = Date.now();
    this.header('architecture lint');

    const analyzer = new ArchitectureAnalyzer();
    const graph = await analyzer.analyze();

    const nodeById = new Map(graph.nodes.map(n => [n.id, n]));
    let violationCount = 0;

    for (const edge of graph.edges) {
      const source = nodeById.get(edge.source);
      const target = nodeById.get(edge.target);

      if (!source || !target) continue;

      const violation = LintCommand.isViolation(source.type, target.type, edge.type);
      if (violation) {
        violationCount++;
        this.item(`${source.name} (${source.type.toLowerCase()})`, 'error', { tag: `[${target.name}]` });
        this.log(`    ${violation}`);
      }
    }

    const durationMs = Date.now() - startTime;
    if (graph.incomplete) {
      const loadCount = Array.isArray(graph.loadErrors) ? graph.loadErrors.length : 0;
      this.completionError(`analysis incomplete: ${loadCount} file${loadCount === 1 ? '' : 's'} failed to load`, durationMs);
      return 1;
    }
    if (violationCount === 0) {
      this.completion('architecture looks good', durationMs);
      return 0;
    }

    this.completionError(`found ${violationCount} architecture violation${violationCount === 1 ? '' : 's'}`, durationMs);
    return 1;
  }

  static isViolation(sourceType, targetType, edgeType = 'depends') {
    return ArchitectureAnalyzer.isViolation(sourceType, targetType, edgeType);
  }
}