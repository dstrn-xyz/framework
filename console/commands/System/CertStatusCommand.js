/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import CertCommand from './CertCommand.js';

export default class CertStatusCommand extends CertCommand {
  action = 'status';

  get signature() {
    return 'cert:status {--domain= : domain name(s)} {--dir= : target project directory}';
  }

  get description() {
    return 'check tls certificate status';
  }
}
