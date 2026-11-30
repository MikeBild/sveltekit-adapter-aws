import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'dotenv';

export interface Deployment {
  artifactPath: string;
  cdkProjectPath: string;
  envFile: string;
  stackName: string;
  profile?: string;
  region?: string;
  FQDN?: string;
  zoneName?: string;
  tags?: Record<string, string>;
  MEMORY_SIZE?: number;
  LOG_RETENTION_DAYS?: number;
}

export function runCdk(command: 'deploy' | 'destroy' | 'synth', config: Deployment, overrides = {}) {
  const root = resolve(config.artifactPath);
  const envFile = resolve(config.envFile);
  const fileEnv = existsSync(envFile) ? parse(readFileSync(envFile)) : {};
  const env: NodeJS.ProcessEnv = { ...fileEnv, ...process.env, ...overrides };
  const profile = config.profile ?? env.AWS_PROFILE;
  const stack = config.stackName;
  const cli = createRequire(import.meta.url).resolve('aws-cdk/bin/cdk');
  const app = process.platform === 'win32' ? 'node "%ADAPTER_CDK_APP%"' : 'node "$ADAPTER_CDK_APP"';
  const output = join(root, 'cdk-outputs.json');
  const result = spawnSync(
    process.execPath,
    [
      cli,
      command,
      stack,
      '--app',
      app,
      '--output',
      join(root, 'cdk.out'),
      ...(profile ? ['--profile', profile] : []),
      ...(command === 'deploy' ? ['--require-approval', 'never', '--outputs-file', output] : []),
    ],
    {
      stdio: 'inherit',
      env: {
        ...env,
        ADAPTER_CDK_APP: config.cdkProjectPath,
        STACKNAME: stack,
        PROJECT_PATH: envFile,
        SERVER_PATH: join(root, 'server'),
        STATIC_PATH: join(root, 'assets'),
        PRERENDERED_PATH: join(root, 'prerendered'),
        ROUTE_MANIFEST: join(root, 'routes.json'),
        AWS_REGION: config.region ?? env.AWS_REGION ?? env.AWS_DEFAULT_REGION,
        AWS_DEFAULT_REGION: config.region ?? env.AWS_DEFAULT_REGION ?? env.AWS_REGION,
        FQDN: config.FQDN ?? env.FQDN,
        ZONE_NAME: config.zoneName ?? env.ZONE_NAME,
        MEMORY_SIZE: config.MEMORY_SIZE?.toString() ?? env.MEMORY_SIZE,
        LOG_RETENTION_DAYS: config.LOG_RETENTION_DAYS?.toString() ?? env.LOG_RETENTION_DAYS,
        STACK_TAGS: JSON.stringify(config.tags ?? {}),
      },
    }
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`CDK ${command} failed (${result.signal ?? result.status})`);
  if (command === 'deploy') {
    const values = JSON.parse(readFileSync(output, 'utf8'))[stack];
    let contents = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
    for (const [name, value] of Object.entries(values ?? {})) {
      if (!/^\w+$/.test(name) || name.includes('ExportsOutput')) continue;
      const key = name.toUpperCase();
      const line = key + '=' + JSON.stringify(value);
      const pattern = new RegExp('^' + key + '=.*$', 'm');
      contents = pattern.test(contents)
        ? contents.replace(pattern, () => line)
        : contents.trimEnd() + '\n' + line + '\n';
    }
    writeFileSync(envFile, contents, { mode: 0o600 });
  }
}
