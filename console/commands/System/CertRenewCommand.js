/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import CertCommand from './CertCommand.js';

export default class CertRenewCommand extends CertCommand {
  action = 'renew';

  get signature() {
    return 'cert:renew {--domain= : domain name(s)} {--email= : acme email} {--dir= : target project directory} {--staging : use staging ca}';
  }

  get description() {
    return 'renew tls certificate via acme';
  }
}
