# SvelteKit Adapter AWS

Deploy a SvelteKit 3 application to AWS with CloudFront, a private S3 bucket, API Gateway HTTP API and a Node.js 24 Lambda. The adapter produces deployment artifacts locally and uses AWS CDK v2 to deploy them.

## Quick start

Use Node.js 24 or later. In a new project, run `npx sv create my-app`, select the minimal SvelteKit template and install its dependencies. In the project directory, run:

```sh
npm install -D https://github.com/MikeBild/sveltekit-adapter-aws/releases/download/v5.0.0/sveltekit-adapter-aws-5.0.0.tgz
```

Configure the adapter in the existing `vite.config.ts`:

```ts
import { defineConfig } from 'vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { adapter } from 'sveltekit-adapter-aws';

export default defineConfig({
  plugins: [sveltekit({ adapter: adapter() })],
});
```

`npm run build` prints the local artifact directory (default `build/`). You can build and test the application without AWS credentials.

## Deploy and destroy

Configure the AWS CLI for your target account. Bootstrap CDK **once per account and region**. For example, in a POSIX shell:

```sh
export AWS_PROFILE=staging
export AWS_REGION=eu-central-1
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
npx cdk bootstrap "aws://${ACCOUNT_ID}/${AWS_REGION}" --profile "$AWS_PROFILE"
npm run build
npx sveltekit-aws-deploy
```

The command deploys the application stack, prints its CloudFront URL and writes `APPURL` and `STACKNAME` to the selected environment file. The bootstrap stack is named `CDKToolkit`. Give the application its own stack name. An SSM error mentioning `/cdk-bootstrap/.../version` usually means the selected account and region need bootstrapping. The deployment identity needs permission to use the CDK bootstrap roles.

Subsequent deployments update the same stack. To remove it, run `npx --no-install destroy` from the same working directory with the same AWS credentials. Both commands accept the artifact directory as their first argument. Destroy removes application resources including the static bucket and its contents. Keep the built artifacts until teardown.

## Configuration

Pass these options to `adapter({...})`.

| Option | Purpose |
| --- | --- |
| `artifactPath` | Output directory, default `build`. The adapter regenerates its assets, prerendered and server subdirectories on each build. |
| `autoDeploy` | Set to `true` to deploy during the build. The default is `false`. CDK failures propagate to the caller. |
| `stackName` | Application stack name, default `sveltekit-adapter-aws-webapp`. Use separate names for staging and production. |
| `profile`, `region` | AWS CLI profile and target region. Explicit options take precedence over the AWS environment. |
| `envFile` | Application environment file, default `.env`. Its application variables become Lambda environment variables. Keep deployment credentials in an AWS profile or role. |
| `env` | Additional process environment for automatic CDK deployment. |
| `tags` | Stack resource tags, e.g. `{ owner: 'platform', stage: 'dev' }`. |
| `FQDN`, `zoneName` | Optional public hostname and existing Route 53 hosted zone. For `app.example.test`, use `example.test`. The adapter infers the registrable domain by default. Specify the zone for delegated subdomains. |
| `MEMORY_SIZE`, `LOG_RETENTION_DAYS` | SSR memory in MB (default 128) and log retention in days (default 7). Use a CloudWatch-supported retention period. |
| `cdkProjectPath` | Custom CDK application entry file, executed with Node.js. The package exports `AWSAdapterStack` for custom stacks. |
| `esbuildOptions` | Override `target`, `format` (ESM or CJS), `external` or `banner`. Default target is Node.js 24, default format ESM. Supply any external runtime modules with your deployment. |

For separate environments, select the stage in the Vite config, for example `defineConfig(({ mode }) => ({ plugins: [sveltekit({ adapter: adapter({ stackName: 'web-' + mode, artifactPath: 'build-' + mode, envFile: '.env.' + mode, profile: mode }) })] }))`. Build with `npm run build -- --mode staging`, then deploy with `npx sveltekit-aws-deploy build-staging`.

## Routing and domains

The default URL is the generated CloudFront hostname. For a custom domain, delegate the public hosted zone in Route 53 and supply `FQDN`. The stack creates a DNS-validated certificate in `us-east-1` for CloudFront and an alias record pointing to the distribution.

Immutable framework assets use a cached S3 behavior. A CloudFront viewer-request function uses exact paths in a KeyValueStore to select S3 for other static files and prerendered pages on GET and HEAD. SSR, form submissions and dynamic data requests go to API Gateway. This uses one additional cache behavior regardless of the number of assets. CloudFront KeyValueStore quotas apply to the route manifest. The handler supports API Gateway v1 and v2 payloads. The built-in stack uses v2.

![Architecture](architecture.png)

## Migrating from 4.5.1

Upgrade the application to SvelteKit 3 and Svelte 5 first. Move the adapter configuration from `kit.adapter` in `svelte.config.js` into the `sveltekit()` Vite plugin. Version 5 shares the application's SvelteKit installation via a peer dependency. The adapter is an ES module. Use the named imports `adapter` and `AWSAdapterStack`.

Rebuild before deploying or destroying a v5 stack. The local deployment manifest records paths for the build machine. Review the CloudFormation changes before updating an existing environment, particularly the origin access control, route store, Lambda runtime and log group.

## Examples

- The [basic example](https://github.com/MikeBild/sveltekit-adapter-aws-basic-example) builds and deploys a prerendered app with the default CDK stack.
- The [advanced example](https://github.com/MikeBild/sveltekit-adapter-aws-advanced-example) uses a custom CDK app, a DynamoDB-backed SSR route and a service worker.
- The [workshop example](https://github.com/MikeBild/serverless-workshop-sveltekit) uses the earlier adapter configuration.

## Further reading

Further reading in German includes [SvelteKit Adapter AWS: Framework trifft Cloud](https://www.mikebild.dev/de/blog/sveltekit-adapter-aws/) and [Adapter-Design: wo Frameworks enden](https://www.mikebild.dev/de/blog/adapter-design-framework-grenzen/) on mikebild.dev, the workshop [Svelte 5 und SvelteKit mit TypeScript](https://workshops.mikebild.dev/w/svelte/remote/) with [slides](https://slides.mikebild.dev/introduction-svelte.html) and [exercises](https://github.com/MikeBild/introduction-svelte), and the workshop [AWS Serverless mit Lambda, CDK und DynamoDB](https://workshops.mikebild.dev/w/aws-serverless/remote/).
