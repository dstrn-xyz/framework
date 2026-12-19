/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from '../../Command.js';
import ArchitectureAnalyzer from '../../ArchitectureAnalyzer.js';

export default class GraphCommand extends Command {
  get signature() {
    return 'graph {--json : output as json}';
  }

  get description() {
    return 'generate a live dependency graph of how the application is wired';
  }

  get group() {
    return 'architecture';
  }

  async handle(args = []) {
    const { options } = this.parseCommandArguments(args, { booleans: ['json'] });
    const isJson = Boolean(options.json);
    const analyzer = new ArchitectureAnalyzer();
    const graph = await analyzer.analyze();

    if (isJson) {
      console.log(JSON.stringify(graph, null, 2));
      return 0;
    }

    const httpRoutes = graph.nodes.filter(n => n.type === 'Route');
    const socketRoutes = graph.nodes.filter(n => n.type === 'SocketWire');

    if (httpRoutes.length === 0 && socketRoutes.length === 0) {
      this.completion('no routes or socket wires found');
      return 0;
    }

    const nodeById = new Map(graph.nodes.map(n => [n.id, n]));
    const edgesBySource = {};
    for (const edge of graph.edges) {
      if (!edgesBySource[edge.source]) edgesBySource[edge.source] = [];
      edgesBySource[edge.source].push(edge);
    }

    const colors = this.colors;

    this.header('dependency graph of how the application is wired');

    if (httpRoutes.length > 0) {
      console.log(`${colors.dim}http routes${colors.reset}`);
      this.#renderTree(httpRoutes, edgesBySource, nodeById, colors.green);
    }

    if (socketRoutes.length > 0) {
      if (httpRoutes.length > 0) console.log('');
      console.log(`${colors.dim}socket routes${colors.reset}`);
      this.#renderTree(socketRoutes, edgesBySource, nodeById, colors.cyan);
    }

    console.log('');
    return 0;
  }

  #renderTree(roots, edgesBySource, nodeById, labelColor) {
    const colors = this.colors;
    for (const root of roots) {
      const rootLabel = root.name.toLowerCase();
      console.log(`${labelColor}${rootLabel}${colors.reset}`);

      const edges = edgesBySource[root.id] || [];
      for (const edge of edges) {
        const childNode = nodeById.get(edge.target);
        if (!childNode) continue;

        if (childNode.type === 'Middleware') {
          console.log(` └─ ${colors.magenta}${childNode.name}${colors.reset}`);
        } else if (childNode.type === 'Controller') {
          const controllerEdges = edgesBySource[childNode.id] || [];
          const models = controllerEdges
            .map(e => nodeById.get(e.target))
            .filter(n => n && n.type === 'Model')
            .map(n => n.name);

          const deps = models.length > 0 ? ` (${models.join(', ')})` : '';
          console.log(` └─ ${colors.orange}${childNode.name}${colors.reset}${deps}`);

          if (edge.method) {
            console.log(`     └─ ${colors.dim}${edge.method}()${colors.reset}`);
          }
        }
      }
    }
  }
}