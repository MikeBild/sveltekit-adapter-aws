import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import { server } from './instance.js';

const initialized = server.init({
  env: process.env,
  read: (file) => Readable.toWeb(createReadStream(join(process.env.LAMBDA_TASK_ROOT ?? process.cwd(), 'files', file))),
});

function queryV1(event) {
  const query = new URLSearchParams();
  const params = event.multiValueQueryStringParameters ?? event.queryStringParameters ?? {};
  for (const [key, values] of Object.entries(params)) {
    for (const value of [].concat(values)) query.append(key, value ?? '');
  }
  return query.toString();
}

export async function handler(event) {
  await initialized;
  const v2 = event.version === '2.0';
  const context = event.requestContext;
  const method = v2 ? context.http.method : event.httpMethod;
  const headers = new Headers(event.headers ?? {});
  for (const [name, values] of Object.entries(event.multiValueHeaders ?? {})) {
    headers.delete(name);
    for (const value of values) headers.append(name, value);
  }
  if (event.cookies?.length) headers.set('cookie', event.cookies.join('; '));
  const origin = process.env.ORIGIN ?? 'https://' + (headers.get('x-adapter-host') ?? context.domainName);
  const path = v2 ? (event.rawPath ?? context.http.path) : event.path;
  const query = v2 ? event.rawQueryString : queryV1(event);
  const request = new Request(origin + path + (query ? '?' + query : ''), {
    headers,
    method,
    body:
      method === 'GET' || method === 'HEAD' || event.body == null
        ? undefined
        : Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8'),
  });
  const response = await server.respond(request, {
    getClientAddress: () =>
      context.http?.sourceIp ?? context.identity?.sourceIp ?? headers.get('x-forwarded-for')?.split(',')[0]?.trim(),
  });
  const result = {
    statusCode: response.status,
    headers: Object.fromEntries(response.headers),
    isBase64Encoded: true,
    body: Buffer.from(await response.arrayBuffer()).toString('base64'),
  };
  const cookies = response.headers.getSetCookie();
  delete result.headers['set-cookie'];
  if (cookies.length) {
    if (v2) result.cookies = cookies;
    else result.multiValueHeaders = { 'set-cookie': cookies };
  }
  return result;
}
