import { loadEnvFile } from '../src/env.mjs';
import { getRuntimeConfigStatus } from '../src/config-store.mjs';

loadEnvFile();

const status = await getRuntimeConfigStatus();
console.log(JSON.stringify(status, null, 2));
