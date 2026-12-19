/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import readline from "readline";
import Terminal from "./Terminal.js";

export async function confirmSelect(message) {
  const options = ["no", "yes"];
  let index = 0;

  const { yellow: YELLOW, reset: RESET } = Terminal.colors;

  let optionsPrinted = false;

  function renderOptions() {
    if (optionsPrinted) {
      readline.moveCursor(process.stdout, 0, -options.length);
    }

    for (let i = 0; i < options.length; i++) {
      readline.clearLine(process.stdout, 0);
      readline.cursorTo(process.stdout, 0);

      if (i === index) {
        process.stdout.write(`❯ ${YELLOW}${options[i]}${RESET}\n`);
      } else {
        process.stdout.write(`  ${options[i]}\n`);
      }
    }

    optionsPrinted = true;
  }

  return new Promise(resolve => {
    console.log(message + "\n");

    if (!process.stdin.isTTY) {
      resolve(false);
      return;
    }

    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);

    renderOptions();

    const onKey = (_, key) => {
      if (!key) return;

      if (key.name === "up" || key.name === "left") {
        index = (index - 1 + options.length) % options.length;
        renderOptions();
      }

      if (key.name === "down" || key.name === "right") {
        index = (index + 1) % options.length;
        renderOptions();
      }

      if (key.name === "y" || key.sequence === "y" || key.sequence === "Y") {
        cleanup();
        resolve(true);
      }

      if (key.name === "n" || key.sequence === "n" || key.sequence === "N") {
        cleanup();
        resolve(false);
      }

      if (key.name === "return") {
        cleanup();
        resolve(options[index] === "yes");
      }

      if (key.ctrl && key.name === "c") {
        cleanup();
        process.exit(130);
      }

      if (key.ctrl && key.name === "d") {
        cleanup();
        resolve(false);
      }
    };

    const onEnd = () => {
      cleanup();
      resolve(false);
    };

    function cleanup() {
      process.stdin.removeListener("keypress", onKey);
      process.stdin.removeListener("end", onEnd);
      process.stdin.removeListener("close", onEnd);
      process.stdin.setRawMode(false);
      process.stdin.pause();
    }

    process.stdin.on("keypress", onKey);
    process.stdin.on("end", onEnd);
    process.stdin.on("close", onEnd);
  });
}