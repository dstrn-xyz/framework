#!/usr/bin/env node

/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * dframework cli
 * entry point that delegates execution to the core console kernel
 */

import Kernel from '../console/Kernel.js';

const kernel = new Kernel();

kernel.handle(process.argv.slice(2)).catch((err) => {
  console.error(err);
  process.exit(1);
});