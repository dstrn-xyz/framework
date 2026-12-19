/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import CertCommand from './CertCommand.js';

export default class CertObtainCommand extends CertCommand {
  action = 'obtain';

  get signature() {
    return 'cert:obtain {--domain= : domain name(s)} {--email= : acme email} {--dir= : target project directory} {--staging : use staging ca}';
  }

  get description() {
    return 'obtain tls certificate via acme';
  }
}
