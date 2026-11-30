import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { getDomain } from 'tldts';
import { Construct } from 'constructs';
import {
  StackProps,
  Tags,
  aws_logs,
  Stack,
  Fn,
  RemovalPolicy,
  Duration,
  CfnOutput,
  aws_lambda,
  aws_s3,
  aws_s3_deployment,
  aws_cloudfront_origins,
  aws_certificatemanager,
  aws_route53,
  aws_route53_targets,
  aws_cloudfront,
} from 'aws-cdk-lib';
import { CorsHttpMethod, HttpApi, IHttpApi, PayloadFormatVersion } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { parse } from 'dotenv';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';

export interface AWSAdapterStackProps extends StackProps {
  FQDN?: string;
  account?: string;
  region?: string;
  serverHandlerPolicies?: PolicyStatement[];
  zoneName?: string;
}

export class AWSAdapterStack extends Stack {
  bucket: aws_s3.IBucket;
  serverHandler: aws_lambda.IFunction;
  httpApi: IHttpApi;
  hostedZone!: aws_route53.IHostedZone;
  certificate!: aws_certificatemanager.ICertificate;

  constructor(scope: Construct, id: string, props: AWSAdapterStackProps) {
    super(scope, id, props);
    for (const [key, value] of Object.entries(props.tags ?? {})) Tags.of(this).add(key, value);

    const manifestPath = process.env.ROUTE_MANIFEST ?? join(dirname(process.env.SERVER_PATH!), 'routes.json');
    const manifest: {
      immutablePattern: string;
      routes: [string, string][];
      redirects: Record<string, { status: number; location: string }>;
    } = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const immutablePrefix = '/' + manifest.immutablePattern.slice(0, -1);
    const entries = new Map(manifest.routes.filter(([key]) => !key.startsWith(immutablePrefix)));
    for (const [path, redirect] of Object.entries(manifest.redirects)) entries.set(path, JSON.stringify(redirect));
    const projectPath = process.env.PROJECT_PATH;
    const serverPath = process.env.SERVER_PATH;
    const staticPath = process.env.STATIC_PATH;
    const prerenderedPath = process.env.PRERENDERED_PATH;
    const logRetention = parseInt(process.env.LOG_RETENTION_DAYS!) || 7;
    const memorySize = parseInt(process.env.MEMORY_SIZE!) || 128;
    const environment = projectPath && existsSync(projectPath) ? parse(readFileSync(projectPath)) : {};
    for (const key of Object.keys(environment)) {
      if (key.startsWith('AWS_') || ['FQDN', 'ZONE_NAME', 'STACKNAME', 'APPURL'].includes(key)) delete environment[key];
    }
    const fqdn = props.FQDN || process.env.FQDN;
    const domainName = props.zoneName || process.env.ZONE_NAME || (fqdn && getDomain(fqdn));

    this.serverHandler = new aws_lambda.Function(this, 'LambdaServerFunctionHandler', {
      code: new aws_lambda.AssetCode(serverPath!),
      handler: 'index.handler',
      runtime: aws_lambda.Runtime.NODEJS_24_X,
      timeout: Duration.minutes(15),
      memorySize,
      logGroup: new aws_logs.LogGroup(this, 'ServerLogs', { retention: logRetention }),
      environment,
    });

    props.serverHandlerPolicies?.forEach((policy) => this.serverHandler.addToRolePolicy(policy));

    this.httpApi = new HttpApi(this, 'API', {
      corsPreflight: {
        allowHeaders: ['*'],
        allowMethods: [CorsHttpMethod.ANY],
        allowOrigins: ['*'],
        maxAge: Duration.days(1),
      },
      defaultIntegration: new HttpLambdaIntegration('LambdaServerIntegration', this.serverHandler, {
        payloadFormatVersion: PayloadFormatVersion.VERSION_2_0,
      }),
    });

    this.bucket = new aws_s3.Bucket(this, 'StaticContentBucket', {
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    if (fqdn) {
      this.hostedZone = aws_route53.HostedZone.fromLookup(this, 'HostedZone', {
        domainName: domainName || fqdn,
      }) as aws_route53.HostedZone;

      this.certificate = new aws_certificatemanager.DnsValidatedCertificate(this, 'DnsValidatedCertificate', {
        domainName: fqdn,
        hostedZone: this.hostedZone,
        region: 'us-east-1',
      });
    }

    const data = JSON.stringify({ data: Array.from(entries, ([key, value]) => ({ key, value })) });
    // CloudFront imports initial data only when a store is created.
    const hash = createHash('sha256').update(data).digest('hex').slice(0, 16);
    const store = new aws_cloudfront.KeyValueStore(this, 'Routes' + hash, {
      source: entries.size ? aws_cloudfront.ImportSource.fromInline(data) : undefined,
    });
    const router = new aws_cloudfront.Function(this, 'Router', {
      runtime: aws_cloudfront.FunctionRuntime.JS_2_0,
      keyValueStore: store,
      code: aws_cloudfront.FunctionCode.fromFile({
        filePath: fileURLToPath(new URL('../../lambda/router.js', import.meta.url)),
      }),
    });
    const distribution = new aws_cloudfront.Distribution(this, 'CloudFrontDistribution', {
      priceClass: aws_cloudfront.PriceClass.PRICE_CLASS_100,
      enabled: true,
      defaultRootObject: '',
      sslSupportMethod: aws_cloudfront.SSLMethod.SNI,
      domainNames: fqdn ? [fqdn] : [],
      certificate: this.certificate,
      defaultBehavior: {
        compress: true,
        origin: new aws_cloudfront_origins.HttpOrigin(Fn.select(1, Fn.split('://', this.httpApi.apiEndpoint)), {
          protocolPolicy: aws_cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
        }),
        viewerProtocolPolicy: aws_cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: aws_cloudfront.AllowedMethods.ALLOW_ALL,
        functionAssociations: [{ eventType: aws_cloudfront.FunctionEventType.VIEWER_REQUEST, function: router }],
        originRequestPolicy: aws_cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        cachePolicy: aws_cloudfront.CachePolicy.CACHING_DISABLED,
      },
    });

    const s3Origin = aws_cloudfront_origins.S3BucketOrigin.withOriginAccessControl(this.bucket, {
      originId: 'StaticAssets',
    });
    // Register the private origin and cache immutable framework assets directly.
    distribution.addBehavior(manifest.immutablePattern, s3Origin, {
      viewerProtocolPolicy: aws_cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: aws_cloudfront.CachePolicy.CACHING_OPTIMIZED,
    });

    if (fqdn) {
      new aws_route53.ARecord(this, 'ARecord', {
        recordName: fqdn,
        target: aws_route53.RecordTarget.fromAlias(new aws_route53_targets.CloudFrontTarget(distribution)),
        zone: this.hostedZone,
      });
    }

    const sources = [staticPath, prerenderedPath]
      .filter(
        (path): path is string =>
          !!path && readdirSync(path, { recursive: true, withFileTypes: true }).some((entry) => entry.isFile())
      )
      .map((path) => aws_s3_deployment.Source.asset(path));
    if (sources.length)
      new aws_s3_deployment.BucketDeployment(this, 'StaticContentDeployment', {
        destinationBucket: this.bucket,
        sources,
        retainOnDelete: false,
        prune: true,
        distribution,
        distributionPaths: ['/*'],
      });

    new CfnOutput(this, 'appUrl', {
      value: fqdn ? `https://${fqdn}` : `https://${distribution.domainName}`,
    });

    new CfnOutput(this, 'stackName', { value: id });
  }
}
