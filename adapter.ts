import type { Adapter } from '@sveltejs/kit';
import { build, type BuildOptions } from 'esbuild';
import { copyFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCdk, type Deployment } from './lib/deployment.js';

export interface AWSAdapterProps extends Partial<Deployment> {
  autoDeploy?: boolean;
  esbuildOptions?: Pick<BuildOptions, 'external' | 'format' | 'target' | 'banner'>;
  env?: Record<string, string>;
}

export function adapter(options: AWSAdapterProps = {}): Adapter {
  return {
    name: 'sveltekit-adapter-aws',
    supports: { read: () => true, instrumentation: () => true },
    async adapt(builder) {
      const root = resolve(options.artifactPath ?? 'build');
      const staging = builder.getBuildDirectory('adapter-aws');
      if (
        [process.cwd(), staging].some(
          (path) => !relative(root, path).startsWith('..' + sep) && relative(root, path) !== '..'
        )
      ) {
        throw new Error('Choose a separate artifactPath for generated build files');
      }
      const { autoDeploy, env, esbuildOptions, ...settings } = options;
      const deployment: Deployment = {
        ...settings,
        profile: settings.profile ?? env?.AWS_PROFILE,
        region: settings.region ?? env?.AWS_REGION ?? env?.AWS_DEFAULT_REGION,
        FQDN: settings.FQDN ?? env?.FQDN,
        zoneName: settings.zoneName ?? env?.ZONE_NAME,
        artifactPath: root,
        stackName: settings.stackName ?? env?.STACKNAME ?? process.env.STACKNAME ?? 'sveltekit-adapter-aws-webapp',
        envFile: resolve(settings.envFile ?? '.env'),
        cdkProjectPath: resolve(
          settings.cdkProjectPath ?? fileURLToPath(new URL('./deploy/index.js', import.meta.url))
        ),
      };
      const assets = join(root, 'assets');
      const prerendered = join(root, 'prerendered');
      const server = join(root, 'server');
      for (const dir of [assets, prerendered, server, staging]) {
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
      }
      const base = builder.config.paths.base;
      const routes = new Map<string, string>();
      const uri = (file: string) => '/' + file.split(sep).join('/').split('/').map(encodeURIComponent).join('/');
      for (const file of builder.writeClient(join(assets, base))) routes.set(base + uri(file), base + uri(file));
      for (const file of builder.writePrerendered(prerendered)) routes.set(base + uri(file), uri(file));
      for (const [path, page] of builder.prerendered.pages) routes.set(encodeURI(path), uri(page.file));
      const redirects = Object.fromEntries(
        Array.from(builder.prerendered.redirects, ([path, redirect]) => [encodeURI(path), redirect])
      );
      writeFileSync(
        join(root, 'routes.json'),
        JSON.stringify({ routes: [...routes], redirects, immutablePattern: builder.getAppPath() + '/immutable/*' })
      );
      builder.generateServerInstance(join(staging, 'instance.js'));
      const entry = join(staging, 'handler.js');
      copyFileSync(fileURLToPath(new URL('../lambda/serverless.js', import.meta.url)), entry);
      if (builder.hasServerInstrumentationFile()) {
        builder.instrument({
          entrypoint: entry,
          instrumentation: join(builder.getServerDirectory(), 'instrumentation.server.js'),
          initializer: builder.createInstrumentationInitializer({ outputDirectory: staging }),
          module: { exports: ['handler'] },
        });
      }
      for (const file of builder.findServerAssets(builder.routes)) {
        const dest = join(server, 'files', file);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(join(builder.getServerDirectory(), file), dest);
      }
      const format = esbuildOptions?.format ?? 'esm';
      if (!['cjs', 'esm'].includes(format)) throw new Error('Lambda requires esm or cjs output');
      await build({
        ...esbuildOptions,
        entryPoints: [entry],
        outfile: join(server, format === 'esm' ? 'index.mjs' : 'index.cjs'),
        bundle: true,
        platform: 'node',
        format,
        target: esbuildOptions?.target ?? 'node24',
        banner:
          format === 'esm'
            ? {
                ...esbuildOptions?.banner,
                js:
                  "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);\n" +
                  (esbuildOptions?.banner?.js ?? ''),
              }
            : esbuildOptions?.banner,
      });
      writeFileSync(join(root, 'deployment.json'), JSON.stringify(deployment, null, 2));
      builder.log.success(`AWS artifacts written to ${root}`);
      if (autoDeploy) runCdk('deploy', deployment, env);
    },
  };
}
