#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runCdk } from '../lib/deployment.js';

const manifest = resolve(process.argv[2] ?? 'build', 'deployment.json');
runCdk('destroy', JSON.parse(readFileSync(manifest, 'utf8')));
