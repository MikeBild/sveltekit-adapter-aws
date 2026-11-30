import cf from 'cloudfront';
const store = cf.kvs();

async function handler(event) {
  const request = event.request;
  if ((request.method === 'GET' || request.method === 'HEAD') && (await store.exists(request.uri))) {
    const route = await store.get(request.uri);
    if (route[0] === '{') {
      const redirect = JSON.parse(route);
      return { statusCode: redirect.status, headers: { location: { value: redirect.location } } };
    }
    request.uri = route;
    request.querystring = {};
    request.cookies = {};
    delete request.headers.authorization;
    cf.selectRequestOriginById('StaticAssets');
  } else {
    request.headers['x-adapter-host'] = { value: request.headers.host.value };
    for (const key of Object.keys(request.querystring)) {
      if (key[0] === '/') {
        request.querystring['%2F' + key.slice(1)] = request.querystring[key];
        delete request.querystring[key];
      }
    }
  }
  return request;
}
