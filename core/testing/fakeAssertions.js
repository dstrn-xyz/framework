/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import DiagnosticError from '../diagnostics/DiagnosticError.js';

export function ensureJobFake(clientFake, globalFake) {
  if (clientFake) return clientFake;
  if (globalFake) return globalFake;
  throw new DiagnosticError(
    'Cannot assert on jobs before faking',
    {
      for: 'testing',
      received: 'no active JobFake',
      expected: 'call Tester.fake({ jobs: true }) or Tester.fakeJobs() before asserting',
    }
  );
}

export function ensureSocketFake(clientFake, globalFake) {
  if (clientFake) return clientFake;
  if (globalFake) return globalFake;
  throw new DiagnosticError(
    'Cannot assert on socket events before faking',
    {
      for: 'testing',
      received: 'no active SocketFake',
      expected: 'call Tester.fake({ socket: true }) or Tester.fakeSocket() before asserting',
    }
  );
}

export function ensureMailFake(clientFake, globalFake) {
  if (clientFake) return clientFake;
  if (globalFake) return globalFake;
  throw new DiagnosticError(
    'Cannot assert on mail before faking',
    {
      for: 'testing',
      received: 'no active MailFake',
      expected: 'call Tester.fake({ mail: true }) or Tester.fakeMail() before asserting',
    }
  );
}
