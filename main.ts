import routes, { Route } from './routes.ts';
import { startCrons } from './crons/index.ts';
import { Page } from './lib/page.ts';
import { AppConfig } from './lib/config.ts';
import { isDavPath } from './lib/auth.ts';
import { defaultSecurityHeaders } from './lib/utils/misc.ts';
import { parseHttpUrl } from './public/ts/utils/misc.ts';

const config = await AppConfig.getConfig();
const MAX_REQUEST_SIZE_IN_MEGABYTES = config.core.maxRequestSizeInMegabytes;
const MAX_UPLOAD_SIZE_IN_MEGABYTES = config.files.maxUploadSizeInMegabytes;
const MAX_REQUEST_SIZE_IN_BYTES = MAX_REQUEST_SIZE_IN_MEGABYTES * 1024 * 1024;
const MAX_UPLOAD_SIZE_IN_BYTES = MAX_UPLOAD_SIZE_IN_MEGABYTES * 1024 * 1024;

function isSameOrigin(request: Request, url: URL, configuredOrigin: string | undefined) {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite === 'same-site' || fetchSite === 'cross-site') {
    return false;
  }

  const requestOrigin = request.headers.get('origin');
  // A TLS-terminating proxy can make the browser's HTTPS origin look like HTTP to the server.
  if (!configuredOrigin && fetchSite === 'same-origin') {
    return requestOrigin !== 'null';
  }

  const origin = configuredOrigin ?? url.origin;
  if (requestOrigin !== null) {
    return requestOrigin === origin;
  }

  const referer = request.headers.get('referer');
  if (referer !== null) {
    return parseHttpUrl(referer)?.origin === origin;
  }

  return fetchSite === 'same-origin';
}

function applyCorsHeadersToResponse(origin: string | undefined, response: Response) {
  const headers = response.headers;
  if (!origin) {
    // DAV responses can include headers from the upstream server.
    for (const name of [...headers.keys()]) {
      if (name.startsWith('access-control-')) {
        headers.delete(name);
      }
    }
    return;
  }

  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Credentials', 'true');
  headers.set(
    'Access-Control-Allow-Headers',
    'Content-Type, Content-Length, Accept-Encoding, X-CSRF-Token, Authorization, accept, origin, Cache-Control, X-Requested-With',
  );
  headers.set(
    'Access-Control-Allow-Methods',
    'POST, OPTIONS, GET, PUT, DELETE',
  );
}

function handleLogging(request: Request, response: Response) {
  console.info(`${new Date().toISOString()} - [${response.status}] ${request.method} ${request.url}`);
  // NOTE: Uncomment when debugging WebDav/CardDav/CalDav stuff
  // if (request.url.includes('/dav') || request.url.includes('/carddav') || request.url.includes('/caldav')) {
  //   console.info(`Request`, request.headers);
  //   try {
  //     console.info((await request.clone().text()) || '<No Body>');
  //   } catch (_error) {
  //     console.info('<No Body>');
  //   }
  //   console.info(`Response`, response.headers);
  //   console.info(`Status`, response.status);
  // }

  return response;
}

async function handler(request: Request) {
  const contentLength = request.headers.get('content-length');
  const url = new URL(request.url);
  const path = url.pathname;

  const isUploadRequest = path.startsWith('/api/files/upload') || path.startsWith('/dav');
  const maxSizeInBytes = isUploadRequest ? MAX_UPLOAD_SIZE_IN_BYTES : MAX_REQUEST_SIZE_IN_BYTES;

  if (contentLength && parseInt(contentLength, 10) > maxSizeInBytes) {
    return new Response('Payload too large', { status: 413 });
  }

  const baseUrl = parseHttpUrl(config.auth.baseUrl);
  // Secondary cookie domains serve their own sessions and don't grant CORS access to the primary origin.
  const isSecondaryDomain = url.hostname !== baseUrl?.hostname &&
    (config.auth.skipCookieDomainSecurity || await AppConfig.isCookieDomainAllowed(url.hostname));
  const corsOrigin = isSecondaryDomain ? undefined : baseUrl?.origin;

  if (request.method === 'OPTIONS' && !isDavPath(path)) {
    const response = new Response(null, { status: 204 });
    applyCorsHeadersToResponse(corsOrigin, response);
    return response;
  }

  // A TLS proxy preserves the secondary host and port, but Deno sees the internal HTTP scheme.
  if (isSecondaryDomain && baseUrl?.protocol === 'https:') {
    url.protocol = 'https:';
  }
  const isWrite = path === '/logout' || !['GET', 'HEAD', 'OPTIONS', 'PROPFIND', 'REPORT'].includes(request.method);
  const isCrossOriginWrite = isWrite && request.headers.has('cookie') && !isSameOrigin(request, url, corsOrigin);

  const routeKeys = Object.keys(routes);

  for (const routeKey of routeKeys) {
    const route: Route = routes[routeKey];
    const match = route.pattern.exec(request.url);

    if (match) {
      const response = await route.handler(request, match, isCrossOriginWrite);

      applyCorsHeadersToResponse(corsOrigin, response);
      for (const [name, value] of Object.entries(defaultSecurityHeaders)) {
        if (!response.headers.get(name)) {
          response.headers.set(name, value);
        }
      }
      handleLogging(request, response);

      return response;
    }
  }

  const notFoundPage: Page = (await import(`/pages/404.ts`)).default;

  const notFoundResponse = await notFoundPage.get!({
    request,
    match: new URLPattern({ pathname: '/' }).exec(request.url) as URLPatternResult,
    isRunningLocally: false,
  });

  const response = new Response(notFoundResponse.body, {
    status: 404,
    headers: notFoundResponse.headers,
  });

  handleLogging(request, response);

  return response;
}

async function notifyServiceManagerReady() {
  const socketAddress = Deno.env.get('NOTIFY_SOCKET');
  if (typeof socketAddress !== 'string') {
    return;
  }

  const result = await (new Deno.Command('systemd-notify', {
    args: ['--ready', `MESSAGE=bewCloud is ready`],
  })).output();
  if (!result.success) {
    const output = new TextDecoder().decode(result.stderr);
    throw new Deno.errors.NotCapable(`Failed to execute “systemd-notify”: ${output} (code ${result.code})`);
  }
}

export const abortController = new AbortController();

const PORT = Deno.env.get('PORT') || 8000;

Deno.serve({ port: PORT as number, signal: abortController.signal }, handler);

startCrons();
notifyServiceManagerReady();
