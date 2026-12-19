/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';
import ArchitectureAnalyzer from '../../ArchitectureAnalyzer.js';

export default class ArchitectureCommand extends Command {
  get signature() {
    return 'architecture';
  }

  get description() {
    return 'provide a simple project quality score based on architecture and dead code';
  }

  get group() {
    return 'architecture';
  }

  async handle() {
    const startTime = Date.now();
    this.header('project architecture health');

    const analyzer = new ArchitectureAnalyzer();
    const graph = await analyzer.analyze();
    let score = 100;

    const nodeById = new Map(graph.nodes.map(n => [n.id, n]));
    let lintViolations = 0;
    for (const edge of graph.edges) {
      const source = nodeById.get(edge.source);
      const target = nodeById.get(edge.target);
      if (source && target && ArchitectureAnalyzer.isViolation(source.type, target.type, edge.type)) {
        lintViolations++;
      }
    }

    if (lintViolations > 0) {
      const penalty = Math.min(lintViolations * 10, 40);
      score -= penalty;
      this.item('architecture structure', 'warn', { tag: `[-${penalty}] (${lintViolations} violation${lintViolations === 1 ? '' : 's'})` });
    } else {
      this.item('architecture structure', 'ok', { tag: '[no violations]' });
    }

    const unreachableNodes = ArchitectureAnalyzer.findUnreachableNodes(graph);
    const unreachable = unreachableNodes.length;

    if (unreachable > 0) {
      const penalty = Math.min(unreachable * 5, 30);
      score -= penalty;
      this.item('code reachability', 'warn', { tag: `[-${penalty}] (${unreachable} unreachable)` });
    } else {
      this.item('code reachability', 'ok', { tag: '[no dead code]' });
    }

    const nonDbNodes = graph.nodes.filter(n => n.type !== 'DBTable');
    const avgDegree = nonDbNodes.length > 0 ? (graph.edges.length / nonDbNodes.length) : 0;
    if (avgDegree > 4) {
      const penalty = Math.min(Math.floor((avgDegree - 4) * 5), 20);
      score -= penalty;
      this.item('project complexity', 'warn', { tag: `[-${penalty}] (${avgDegree.toFixed(1)} edges per node)` });
    } else {
      this.item('project complexity', 'ok', { tag: `[${avgDegree.toFixed(1)} edges per node]` });
    }

    if (graph.incomplete) {
      const loadCount = Array.isArray(graph.loadErrors) ? graph.loadErrors.length : 0;
      this.item('analysis completeness', 'warn', { tag: `[incomplete: ${loadCount} file${loadCount === 1 ? '' : 's'} failed to load]` });
    }

    score = Math.max(0, score);
    const durationMs = Date.now() - startTime;

    if (graph.incomplete) {
      this.completionError(`health score ${score} out of 100 (analysis incomplete)`, durationMs);
      return 1;
    }

    if (score >= 70) {
      this.completion(`health score ${score} out of 100`, durationMs);
      return 0;
    }

    this.completionError(`health score ${score} out of 100`, durationMs);
    return 1;
  }
}
