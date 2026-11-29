#!/usr/bin/env node

import process from 'node:process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopDir = path.resolve(__dirname, '..', 'apps', 'desktop');
const desktopDevScript = path.resolve(desktopDir, 'scripts', 'dev.mjs');

// Run inside the same Node supervisor process so there is no duplicate child wrapper fighting over Ctrl+C / SIGHUP.
process.chdir(desktopDir);
await import(pathToFileURL(desktopDevScript).href);
