import { assertEquals, assertStringIncludes } from '@std/assert';

import { generateHash } from '/public/ts/utils/misc.ts';

import { AppConfig } from './lib/config.ts';
import { UserModel, UserSessionModel } from './lib/models/user.ts';
import type { User } from './lib/types.ts';

Deno.env.set('JWT_SECRET', 'http-server-test-secret');
const { COOKIE_NAME, generateToken, PASSWORD_SALT } = await import('./lib/auth.ts');
const { abortController } = await import('./main.ts');

const baseUrl = 'http://localhost:8000';
const appOrigin = 'https://cloud.example.com';
const siblingOrigin = 'https://other.example.com';

Deno.test({
  name: 'HTTP Server',
  fn: async (t) => {
    let response = await fetch(`${baseUrl}/login`);
    assertEquals(response.status, 200);

    let responseText = await response.text();
    assertEquals(responseText.includes('bewCloud'), true);

    response = await fetch(`${baseUrl}/`, {
      redirect: 'manual',
    });
    assertEquals(response.status, 303);
    assertEquals(response.headers.get('Location'), `/login`);

    response = await fetch(`${baseUrl}/blah`);
    assertEquals(response.status, 404);

    responseText = await response.text();
    assertEquals(responseText.includes('404 - Page not found'), true);

    response = await fetch(`${baseUrl}/public/robots.txt`);
    assertEquals(response.status, 200);

    response = await fetch(`${baseUrl}/public/../main.ts`);
    assertEquals(response.status, 404);

    response = await fetch(`${baseUrl}/public/%2e%2e/main.ts`);
    assertEquals(response.status, 404);

    response = await fetch(`${baseUrl}/public/assets/%2e%2e/%2e%2e/main.ts`);
    assertEquals(response.status, 404);

    const formData = new FormData();
    formData.append('email', 'user@example.com');

    for (const cookie of [undefined, 'theme=dark;']) {
      response = await fetch(`${baseUrl}/login`, {
        method: 'POST',
        headers: cookie ? { cookie } : undefined,
        body: formData,
      });
      assertEquals(response.status, 200);
      assertStringIncludes(await response.text(), 'Error: Password is too short');
    }

    const { auth, files } = await AppConfig.getConfig();
    const originalBaseUrl = auth.baseUrl;
    const originalCookieDomains = auth.allowedCookieDomains;
    const originalSkipCookieDomainSecurity = auth.skipCookieDomainSecurity;
    auth.baseUrl = `${appOrigin}/`;
    auth.allowedCookieDomains = ['cloud.example.com'];
    auth.skipCookieDomainSecurity = false;

    await t.step('only the configured HTTP(S) origin is allowed on responses and preflights', async () => {
      for (const method of ['GET', 'OPTIONS']) {
        const response = await fetch(`${baseUrl}/`, {
          method,
          redirect: 'manual',
          headers: { origin: siblingOrigin },
        });
        assertEquals(response.headers.get('access-control-allow-origin'), appOrigin);
        assertEquals(response.headers.get('access-control-allow-credentials'), 'true');
        assertEquals(response.headers.get('access-control-allow-methods'), 'POST, OPTIONS, GET, PUT, DELETE');
        assertStringIncludes(response.headers.get('access-control-allow-headers')!, 'Authorization');
        assertStringIncludes(response.headers.get('access-control-allow-headers')!, 'Content-Type');
        await response.body?.cancel();
      }
    });

    await t.step('cookie-authenticated writes require a matching origin', async (context) => {
      const user: User = {
        id: 'user',
        email: 'user@example.com',
        hashed_password: await generateHash(`test-password:${PASSWORD_SALT}`, 'SHA-256'),
        subscription: { external: {}, expires_at: '', updated_at: '' },
        status: 'active',
        extra: { is_email_verified: true },
        created_at: new Date(),
      };
      const session = {
        id: 'session',
        user_id: user.id,
        created_at: new Date(),
        last_seen_at: new Date(),
        expires_at: new Date(Date.now() + 60_000),
      };
      const cookie = `${COOKIE_NAME}=${await generateToken({ user_id: user.id, session_id: session.id })}`;
      const updateSort = async (headers: Record<string, string>) => {
        const response = await fetch(`${baseUrl}/api/files/update-sort`, {
          method: 'POST',
          headers: { cookie, ...headers },
          body: JSON.stringify({ sortBy: 'name', sortOrder: 'desc' }),
          redirect: 'manual',
        });
        await response.body?.cancel();
        return response.status;
      };

      const { getById, update } = UserModel;
      const { getById: getSession, update: updateSession, delete: deleteSession } = UserSessionModel;
      try {
        UserModel.getById = () => Promise.resolve(user);
        UserModel.update = () => Promise.resolve();
        UserSessionModel.getById = () => Promise.resolve(session);
        UserSessionModel.update = () => Promise.resolve();
        UserSessionModel.delete = () => Promise.resolve();

        assertEquals(await updateSort({ origin: baseUrl }), 403);
        assertEquals(await updateSort({ origin: siblingOrigin }), 403);
        assertEquals(await updateSort({ origin: `${appOrigin}:8080` }), 403);
        assertEquals(await updateSort({ origin: 'null', referer: appOrigin }), 403);
        assertEquals(await updateSort({ referer: `${siblingOrigin}/` }), 403);
        assertEquals(await updateSort({ 'sec-fetch-site': 'same-site' }), 403);
        assertEquals(await updateSort({}), 403);
        assertEquals(await updateSort({ cookie: `${cookie};` }), 302);
        assertEquals(user.extra.file_sorting, undefined);
        assertEquals(await updateSort({ origin: appOrigin }), 200);
        assertEquals(user.extra.file_sorting, { sort_by: 'name', sort_order: 'desc' });
        assertEquals(await updateSort({ referer: `${appOrigin}/files` }), 200);
        assertEquals(await updateSort({ 'sec-fetch-site': 'same-origin' }), 200);

        await context.step('only session-authenticated DAV writes require a matching origin', async () => {
          const { getByEmail } = UserModel;
          const { rootPath } = files;
          const tempRoot = await Deno.makeTempDir();
          const authorization = `Basic ${btoa(`${user.email}:test-password`)}`;
          const mfaCookie = `${COOKIE_NAME}-mfa=pending`;
          const put = async (headers: Record<string, string>) => {
            const response = await fetch(`${baseUrl}/dav/test.txt`, { method: 'PUT', headers, body: 'test' });
            await response.body?.cancel();
            return response.status;
          };

          try {
            files.rootPath = tempRoot;
            await Deno.mkdir(`${tempRoot}/${user.id}`);
            UserModel.getByEmail = () => Promise.resolve(user);

            assertEquals(await put({ cookie }), 403);
            assertEquals(await put({ cookie, authorization }), 403);
            assertEquals(await put({ cookie, authorization, origin: siblingOrigin }), 403);
            assertEquals(await put({ cookie, origin: appOrigin }), 201);
            assertEquals(await put({ cookie: mfaCookie, authorization }), 201);
            assertEquals(await put({ cookie: `${COOKIE_NAME}=`, authorization }), 201);
            assertEquals(await put({ cookie: `${COOKIE_NAME}=invalid`, authorization }), 201);
            assertEquals(await put({ cookie: 'theme=dark;', authorization }), 201);
            assertEquals(await put({ cookie: mfaCookie }), 401);

            const response = await fetch(`${baseUrl}/mfa-verify`, {
              method: 'POST',
              headers: { cookie: mfaCookie, origin: siblingOrigin },
              redirect: 'manual',
            });
            assertEquals(response.status, 403);
            await response.body?.cancel();
          } finally {
            UserModel.getByEmail = getByEmail;
            files.rootPath = rootPath;
            await Deno.remove(tempRoot, { recursive: true });
          }
        });

        for (
          const { policy, domains, hostOnly } of [
            { policy: 'default', domains: [], hostOnly: false },
            { policy: 'explicit', domains: ['cloud.example.com', 'localhost', 'other.example.com'], hostOnly: false },
            { policy: 'host-only', domains: ['cloud.example.com'], hostOnly: true },
          ]
        ) {
          await context.step(`secondary host writes and logout with the ${policy} cookie policy`, async () => {
            auth.allowedCookieDomains = domains;
            auth.skipCookieDomainSecurity = hostOnly;
            const httpsOrigin = 'https://localhost:8000';

            auth.baseUrl = 'http://cloud.example.com';
            assertEquals(await updateSort({ origin: baseUrl }), 200);
            auth.baseUrl = appOrigin;
            assertEquals(await updateSort({ origin: httpsOrigin, 'sec-fetch-site': 'same-origin' }), 200);
            assertEquals(await updateSort({ origin: httpsOrigin }), 200);
            assertEquals(await updateSort({ referer: `${httpsOrigin}/settings` }), 200);
            assertEquals(await updateSort({ origin: baseUrl }), 403);
            assertEquals(await updateSort({ origin: appOrigin }), 403);
            assertEquals(await updateSort({ origin: siblingOrigin, 'sec-fetch-site': 'same-site' }), 403);
            assertEquals(await updateSort({ origin: 'https://localhost:8080' }), 403);

            for (const [referer, status] of [[appOrigin, 403], [httpsOrigin, 303]] as const) {
              const response = await fetch(`${baseUrl}/logout`, {
                headers: { cookie, referer: `${referer}/settings` },
                redirect: 'manual',
              });
              assertEquals(response.status, status);
              assertEquals(response.headers.has('access-control-allow-origin'), false);
              if (status === 303) {
                const cookie = response.headers.get('set-cookie')!;
                assertStringIncludes(cookie, `${COOKIE_NAME}=`);
                assertEquals(cookie.toLowerCase().includes('domain='), !hostOnly);
              }
              await response.body?.cancel();
            }
          });
        }

        await context.step('same-origin writes behind an HTTPS proxy work without a valid base URL', async () => {
          for (const invalidBaseUrl of ['192.0.2.1', 'localhost:8000']) {
            auth.baseUrl = invalidBaseUrl;
            assertEquals(await updateSort({ origin: appOrigin, 'sec-fetch-site': 'same-origin' }), 200);
            assertEquals(await updateSort({ origin: siblingOrigin, 'sec-fetch-site': 'same-site' }), 403);
            assertEquals(await updateSort({ origin: 'null', 'sec-fetch-site': 'same-origin' }), 403);
            assertEquals(await updateSort({ origin: siblingOrigin }), 403);
          }
        });
      } finally {
        auth.baseUrl = originalBaseUrl;
        auth.allowedCookieDomains = originalCookieDomains;
        auth.skipCookieDomainSecurity = originalSkipCookieDomainSecurity;
        UserModel.getById = getById;
        UserModel.update = update;
        UserSessionModel.getById = getSession;
        UserSessionModel.update = updateSession;
        UserSessionModel.delete = deleteSession;
      }
    });

    await t.step('bare IPs and non-HTTP base URLs omit CORS headers but keep security headers', async () => {
      for (const invalidBaseUrl of ['192.0.2.1', 'localhost:8000', 'ftp://example.com']) {
        auth.baseUrl = invalidBaseUrl;
        for (const method of ['GET', 'OPTIONS']) {
          const response = await fetch(`${baseUrl}/`, { method, redirect: 'manual', headers: { origin: 'null' } });
          assertEquals(response.status, method === 'OPTIONS' ? 204 : 303);
          assertEquals([...response.headers.keys()].some((name) => name.startsWith('access-control-')), false);
          if (method === 'GET') {
            assertEquals(response.headers.get('x-content-type-options'), 'nosniff');
          }
          await response.body?.cancel();
        }
      }
    });

    auth.baseUrl = originalBaseUrl;
    abortController.abort('Test finished');
  },
  sanitizeResources: false,
  sanitizeOps: false,
});
