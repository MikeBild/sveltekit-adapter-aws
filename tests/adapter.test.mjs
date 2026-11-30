import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { App } from 'aws-cdk-lib';
import { AWSAdapterStack } from '../dist/index.js';

const project = mkdtempSync(resolve('.adapter-test-'));
const build = join(project, 'build');
const api = 'app.example.test';
let handler, routes, edge;
before(async () => {
  // Use this package's self-reference as the fixture's adapter.
  for (const item of ['src', 'static', 'vite.config.mjs'])
    cpSync(join('tests/fixture', item), join(project, item), { recursive: true });
  mkdirSync(join(project, 'static/many'));
  for (let i = 0; i < 100; i++) writeFileSync(join(project, 'static/many', i + '.txt'), 'asset');
  execFileSync(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'build'], { cwd: project });
  ({ handler } = await import(join(build, 'server/index.mjs')));
  const manifest = JSON.parse(readFileSync(join(build, 'routes.json')));
  routes = new Map(manifest.routes);
  for (const [path, redirect] of Object.entries(manifest.redirects)) routes.set(path, JSON.stringify(redirect));
  const code = readFileSync('lambda/router.js', 'utf8').replace("import cf from 'cloudfront';", '');
  const cf = {
    kvs: () => ({ exists: (key) => routes.has(key), get: (key) => routes.get(key) }),
    selectRequestOriginById: (id) => assert.equal(id, 'StaticAssets'),
  };
  edge = runInNewContext(code + '\nhandler', { cf });
});
after(() => rmSync(project, { recursive: true, force: true }));

function event(path, method = 'GET') {
  return {
    version: '2.0',
    rawPath: path,
    rawQueryString: '',
    headers: { 'x-adapter-host': api },
    requestContext: { domainName: 'api.example.test', http: { method, sourceIp: '192.0.2.4' } },
  };
}
test('cold start, root, data and named form action', async () => {
  const home = await handler(event('/'));
  assert.equal(home.statusCode, 200);
  assert.match(Buffer.from(home.body, 'base64').toString(), /Adapter home/);
  assert.equal((await handler(event('/account/__data.json'))).statusCode, 200);
  const form = event('/account', 'POST');
  Object.assign(form.headers, {
    origin: 'https://' + api,
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  });
  form.rawQueryString = '%2Fsave';
  form.body = 'value=one';
  const response = await handler(form);
  assert.equal(response.statusCode, 200);
  assert.match(Buffer.from(response.body, 'base64').toString(), /saved/);
});
test('distinct cookies, binary bytes, query values and client IP in both payload formats', async () => {
  for (const v of ['1.0', '2.0']) {
    const e = event('/cookies');
    Object.assign(e, {
      version: v,
      path: '/cookies',
      httpMethod: 'GET',
      rawQueryString: 'repeat=a%26b&repeat=c',
      multiValueQueryStringParameters: { repeat: ['a&b', 'c'] },
    });
    const result = await handler(e);
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers['x-client'], '192.0.2.4');
    assert.equal(result.headers['x-values'], 'a&b|c');
    assert.deepEqual([...Buffer.from(result.body, 'base64')], [0, 255, 127]);
    const cookies = result.cookies ?? result.multiValueHeaders['set-cookie'];
    assert.equal(cookies.length, 2);
    assert.match(cookies[0], /Wed, 21 Oct/);
    assert.equal(result.headers['set-cookie'], undefined);
  }
});
test('imported server asset retains its original bytes', async (t) => {
  t.mock.method(process, 'cwd', () => join(build, 'server'));
  const result = await handler(event('/read'));
  assert.equal(result.statusCode, 200);
  assert.deepEqual(Buffer.from(result.body, 'base64'), readFileSync(join(project, 'src/routes/read/sample.txt')));
});
test('encoded prerendered URLs reach the page and redirect', async () => {
  const request = { method: 'GET', headers: {}, uri: '/caf%C3%A9%20menu' };
  const page = await edge({ request });
  assert.equal(page.uri, '/caf%C3%A9%20menu.html');
  const redirect = await edge({ request: { ...request, uri: '/ancien%20caf%C3%A9' } });
  assert.equal(redirect.statusCode, 308);
  assert.equal(redirect.headers.location.value, '/account/help');
});
test('exact static matches and method-aware routing', async () => {
  for (const [uri, method, key] of [
    ['/account/help', 'GET', '/account/help.html'],
    ['/fonts/nested/sample.txt', 'HEAD', '/fonts/nested/sample.txt'],
    ['/many/99.txt', 'GET', '/many/99.txt'],
    ['/account/__data.json', 'GET', null],
    ['/account/help', 'POST', null],
  ]) {
    const request = { uri, method, headers: { host: { value: api } }, querystring: { '/save': { value: '' } } };
    const result = await edge({ request });
    if (key) assert.equal(result.uri, key);
    else {
      assert.equal(result.headers['x-adapter-host'].value, api);
      assert.ok(result.querystring['%2Fsave']);
    }
  }
});
test('CDK synthesizes supported runtimes, bounded behaviors, tags and nonempty uploads', () => {
  Object.assign(process.env, {
    SERVER_PATH: join(build, 'server'),
    STATIC_PATH: join(build, 'assets'),
    PRERENDERED_PATH: join(build, 'prerendered'),
  });
  const synth = (id, props = {}) => {
    const app = new App({ outdir: join(project, id) });
    const stack = new AWSAdapterStack(app, id, { tags: { owner: 'fixture' }, ...props });
    return Object.values(app.synth().getStackArtifact(stack.artifactId).template.Resources);
  };
  process.env.PROJECT_PATH = join(project, '.env');
  writeFileSync(process.env.PROJECT_PATH, 'AWS_S3_BUCKET=fixture\nAWS_REGION=eu-central-1\nAWS_ACCESS_KEY_ID=test\n');
  const resources = synth('Fixture');
  const server = resources.find((r) => r.Type === 'AWS::Lambda::Function' && r.Properties.Handler === 'index.handler');
  assert.deepEqual(server.Properties.Environment.Variables, { AWS_S3_BUCKET: 'fixture' });
  const dist = resources.find((r) => r.Type === 'AWS::CloudFront::Distribution');
  assert.equal(dist.Properties.DistributionConfig.CacheBehaviors.length, 1);
  assert.ok(dist.Properties.Tags.some((t) => t.Key === 'owner'));
  const runtimes = resources.filter((r) => r.Type === 'AWS::Lambda::Function').map((r) => r.Properties.Runtime);
  assert.ok(runtimes.includes('nodejs24.x'));
  assert.ok(runtimes.every((r) => !/^nodejs(14|16|18|20)\./.test(r)));
  const empty = join(project, 'empty-input');
  mkdirSync(empty);
  Object.assign(process.env, { STATIC_PATH: empty, PRERENDERED_PATH: empty });
  assert.ok(synth('Empty').every((r) => r.Type !== 'Custom::CDKBucketDeployment'));
});
test('a rebuild drops removed files from the route manifest and upload directory', () => {
  rmSync(join(project, 'static/many/99.txt'));
  execFileSync(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'build'], { cwd: project });
  const current = new Map(JSON.parse(readFileSync(join(build, 'routes.json'))).routes);
  assert.equal(current.has('/many/99.txt'), false);
  assert.throws(() => readFileSync(join(build, 'assets/many/99.txt')), { code: 'ENOENT' });
});
test('hosted zone lookup uses apex, registrable domain or explicit delegated zone', () => {
  const account = '111111111111',
    region = 'eu-central-1';
  for (const [index, [fqdn, zoneName, expected]] of [
    ['example.test', undefined, 'example.test'],
    ['app.example.co.uk', undefined, 'example.co.uk'],
    ['app.team.example.test', 'team.example.test', 'team.example.test'],
  ].entries()) {
    const app = new App({
      outdir: join(project, 'dns-' + index),
      context: {
        [`hosted-zone:account=${account}:domainName=${expected}:region=${region}`]: {
          Id: 'ZEXAMPLE',
          Name: expected + '.',
        },
      },
    });
    const stack = new AWSAdapterStack(app, 'Domain', { env: { account, region }, FQDN: fqdn, zoneName });
    const assembly = app.synth();
    assert.deepEqual(assembly.manifest.missing ?? [], []);
    assert.equal(stack.hostedZone.zoneName, expected);
    const resources = Object.values(assembly.getStackArtifact(stack.artifactId).template.Resources);
    const certificate = resources.find(
      (r) => r.Properties?.DomainName === fqdn && r.Properties?.Region === 'us-east-1'
    );
    assert.ok(certificate, 'certificate request targets us-east-1');
  }
});
