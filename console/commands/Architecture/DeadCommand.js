/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';
import ArchitectureAnalyzer from '../../ArchitectureAnalyzer.js';

export default class DeadCommand extends Command {
  get signature() {
    return 'dead';
  }

  get description() {
    return 'detect registered framework objects that are never reachable';
  }

  get group() {
    return 'architecture';
  }

  async handle() {
    const startTime = Date.now();
    this.header('dead code analysis');

    const analyzer = new ArchitectureAnalyzer();
    const graph = await analyzer.analyze();

    const unreachable = ArchitectureAnalyzer.findUnreachableNodes(graph);

    const durationMs = Date.now() - startTime;
    if (graph.incomplete) {
      const loadCount = Array.isArray(graph.loadErrors) ? graph.loadErrors.length : 0;
      this.completionError(`analysis incomplete: ${loadCount} file${loadCount === 1 ? '' : 's'} failed to load`, durationMs);
      return 1;
    }
    if (unreachable.length === 0) {
      this.completion('no dead code found', durationMs);
      return 0;
    }

    for (const node of unreachable) {
      this.item(node.name, 'warn', { tag: `[${node.type.toLowerCase()}]` });
    }

    this.completionError(`found ${unreachable.length} unreachable component${unreachable.length === 1 ? '' : 's'}`, durationMs);
    return 1;
  }
}
