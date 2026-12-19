/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Command from "../../Command.js";
import version from "../../../core/Version.js";

export default class VersionCommand extends Command {
  get signature() {
    return 'version';
  }

  get description() {
    return 'show the installed dframework version';
  }

  handle() {
    this.log(version());
    return 0;
  }
}