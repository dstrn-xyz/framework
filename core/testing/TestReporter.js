/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Terminal from '../../console/Terminal.js';

const colors = Terminal.colors;

function pad(text, time, max = 80) {
  const len = String(text).length + String(time).length + 8;
  return '.'.repeat(Math.max(max - len, 2));
}

/**
 * format node test runner events as compact pass, fail and skip lines with a summary
 * @param {AsyncIterable} source - node test reporter event stream
 * @returns {AsyncGenerator<string>} formatted output lines
 */
export default async function* testReporter(source) {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let startTime = Date.now();
  let currentParent = null;
  const parentSuites = new Set();
  const printedHeaders = new Set();
  const testParent = new Map();
  const testAncestors = new Map();
  const failedSuites = new Set();
  const suiteStack = [];

  for await (const event of source) {
    if (event.type === 'test:enqueue') {
      const nesting = event.data?.nesting;
      if (nesting === 0) {
        currentParent = event.data?.name;
        suiteStack[0] = currentParent;
        suiteStack.length = 1;
      } else if (currentParent) {
        parentSuites.add(currentParent);
        for (let d = 0; d < nesting; d++) {
          if (suiteStack[d]) parentSuites.add(suiteStack[d]);
        }
        if (event.data?.name) {
          testParent.set(event.data.name, currentParent);
          suiteStack[nesting] = event.data.name;
          suiteStack.length = nesting + 1;
          testAncestors.set(event.data.name, suiteStack.slice(0, nesting));
        }
      }
      continue;
    }

    if (event.type === 'test:start') {
      const name = event.data?.name;
      if (parentSuites.has(name) && !printedHeaders.has(name)) {
        printedHeaders.add(name);
        yield `\n  ${colors.accent}${name}${colors.reset}\n`;
        yield `  ${colors.content_d}${'─'.repeat(80)}${colors.reset}\n`;
      }
      continue;
    }

    if (event.type === 'test:pass') {
      const name = event.data?.name;
      if (parentSuites.has(name)) continue;
      if (failedSuites.has(testParent.get(name))) continue;
      if ((testAncestors.get(name) || []).some((suite) => failedSuites.has(suite))) continue;

      if (event.data?.skip) {
        skipped++;
        const reason = typeof event.data.skip === 'string' ? ` (${event.data.skip})` : '';
        const dots = pad(name + reason, 'skip');
        yield ` ${Terminal.badge('SKIP', 'yellow')} ${colors.content_d}${name}${reason} ${dots} skip${colors.reset}\n`;
        continue;
      }

      passed++;
      const ms = `${(event.data?.details?.duration_ms || 0).toFixed(2)}ms`;
      const dots = pad(name, ms);
      yield ` ${Terminal.badge('PASS', 'green')} ${colors.content}${name} ${colors.content_d}${dots} ${colors.reset}${ms}\n`;
      continue;
    }

    if (event.type === 'test:fail') {
      const name = event.data?.name;
      if (parentSuites.has(name)) {
        failedSuites.add(name);
        if (!printedHeaders.has(name)) {
          printedHeaders.add(name);
          yield `\n  ${colors.accent}${name}${colors.reset}\n`;
          yield `  ${colors.content_d}${'─'.repeat(80)}${colors.reset}\n`;
        }
      }

      failed++;
      const ms = `${(event.data?.details?.duration_ms || 0).toFixed(2)}ms`;
      const dots = pad(name, ms);
      yield ` ${Terminal.badge('FAIL', 'red')} ${colors.content}${name} ${colors.content_d}${dots} ${colors.reset}${ms}\n`;

      const err = event.data?.details?.error;
      if (err) {
        const message = err.message || String(err);
        const firstLine = message.split('\n')[0];
        yield `   ${colors.red}${firstLine}${colors.reset}\n`;
        if (err.stack) {
          const stackLines = err.stack.split('\n').filter(l => l.trim().startsWith('at ')).slice(0, 2);
          for (const line of stackLines) {
            yield `   ${colors.content_d}${line.trim()}${colors.reset}\n`;
          }
        }
      }
      continue;
    }
  }

  const totalDuration = Date.now() - startTime;
  const total = passed + failed + skipped;

  if (total > 0) {
    yield `  ${colors.content_d}${'─'.repeat(80)}${colors.reset}\n`;
    const skipText = skipped > 0 ? `, ${skipped} skipped` : '';
    yield `  ${colors.content_d}tests: ${colors.reset}${passed} passed${failed > 0 ? `, ${failed} failed` : ''}${skipText}, ${total} total\n`;
    yield `  ${colors.content_d}time:  ${colors.reset}${totalDuration}ms\n`;

    if (failed > 0) {
      yield `\n ${Terminal.badge('ERROR', 'red')} ${failed} test${failed === 1 ? '' : 's'} failed in ${totalDuration}ms\n\n`;
    } else {
      yield `\n ${Terminal.badge('OK', 'green')} ${passed} test${passed === 1 ? '' : 's'} passed in ${totalDuration}ms\n\n`;
    }
  }
}