import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ url, getClientAddress }) => {
  const headers = new Headers({
    'x-client': getClientAddress(),
    'x-values': url.searchParams.getAll('repeat').join('|'),
  });
  headers.append('set-cookie', 'a=one; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Path=/');
  headers.append('set-cookie', 'b=two; Path=/');
  return new Response(new Uint8Array([0, 255, 127]), { headers });
};
