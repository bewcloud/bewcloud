import { assertEquals, assertNotEquals } from '@std/assert';

import { generateHash } from '/public/ts/utils/misc.ts';

import { generateUploadSessionTag, getDataFromRequest, isUploadSessionTagValid, PASSWORD_SALT } from './auth.ts';
import { AppConfig } from './config.ts';
import { UserModel } from './models/user.ts';
import type { User } from './types.ts';

Deno.test('HTTP Basic authentication with MFA enabled', async (t) => {
  const { auth } = await AppConfig.getConfig();
  const { enableEmailVerification, enableMultiFactor } = auth;
  const originalGetByEmail = UserModel.getByEmail;
  const accountPassword = 'account';
  const davPassword = 'dav:only';
  const user: User = {
    id: 'user',
    email: 'dav@example.com',
    hashed_password: await generateHash(`${accountPassword}:${PASSWORD_SALT}`, 'SHA-256'),
    subscription: { external: {}, expires_at: '', updated_at: '' },
    status: 'active',
    extra: {
      is_email_verified: true,
      multi_factor_auth_methods: [
        { type: 'email', id: 'email', name: 'Email', enabled: true, created_at: new Date(), metadata: {} },
      ],
    },
    created_at: new Date(),
  };
  const authenticate = (path: string, password: string, method = 'GET') =>
    getDataFromRequest(
      new Request(`http://localhost:8000${path}`, {
        method,
        headers: { authorization: `Basic ${btoa(`${user.email}:${password}`)}` },
      }),
    );

  try {
    UserModel.getByEmail = () => Promise.resolve(user);
    auth.enableEmailVerification = true;
    auth.enableMultiFactor = true;

    await t.step('DAV does not require a separate password', async () => {
      assertEquals((await authenticate('/dav', accountPassword))?.user, user);
      user.extra.dav_hashed_password = user.hashed_password;
      assertEquals((await authenticate('/dav', accountPassword))?.user, user);
    });

    user.extra.dav_hashed_password = await generateHash(`${davPassword}:${PASSWORD_SALT}`, 'SHA-256');
    await t.step('DAV accepts either password', async () => {
      for (const path of ['/dav', '/dav/file', '/caldav/', '/carddav/contacts']) {
        assertEquals((await authenticate(path, accountPassword))?.user, user, path);
        assertEquals((await authenticate(path, davPassword))?.user, user, path);
      }
      assertEquals(await authenticate('/dav', 'wrong'), null);
    });

    await t.step('neither password can open settings, change settings or disable MFA over Basic auth', async () => {
      for (const password of [accountPassword, davPassword]) {
        assertEquals(await authenticate('/settings', password), null);
        assertEquals(await authenticate('/settings', password, 'POST'), null);
        assertEquals(await authenticate('/api/auth/multi-factor/disable', password, 'POST'), null);
      }
    });

    await t.step('Basic auth is limited to the DAV route prefixes', async () => {
      for (const path of ['/files', '/dav-extra', '/.well-known/caldav']) {
        assertEquals(await authenticate(path, accountPassword), null, path);
        assertEquals(await authenticate(path, davPassword), null, path);
      }
    });

    await t.step('DAV requires a verified email when verification is enabled', async () => {
      user.extra.is_email_verified = false;
      assertEquals(await authenticate('/dav', accountPassword), null);
      assertEquals(await authenticate('/dav', davPassword), null);
      auth.enableEmailVerification = false;
      assertEquals((await authenticate('/dav', accountPassword))?.user, user);
    });
  } finally {
    UserModel.getByEmail = originalGetByEmail;
    auth.enableEmailVerification = enableEmailVerification;
    auth.enableMultiFactor = enableMultiFactor;
  }
});

Deno.test('that generateUploadSessionTag works', async () => {
  const tag = await generateUploadSessionTag('cf8b3a5e-0e6e-4a9a-9a1e-1f4c0d8b1a11');

  assertEquals(tag, await generateUploadSessionTag('cf8b3a5e-0e6e-4a9a-9a1e-1f4c0d8b1a11'));

  // A queue tagged by another session must not match, otherwise leftover uploads would be accepted under the session that's logged in now
  assertNotEquals(tag, await generateUploadSessionTag('0b2d4f6a-1c3e-4b5d-8e7f-2a9c0b1d3e42'));

  // The raw session id never leaves the server
  assertNotEquals(tag, 'cf8b3a5e-0e6e-4a9a-9a1e-1f4c0d8b1a11');

  assertEquals(await generateUploadSessionTag(), '');
  assertEquals(await generateUploadSessionTag(''), '');
});

Deno.test('that isUploadSessionTagValid requires a matching tag for cookie sessions', async () => {
  const sessionId = 'cf8b3a5e-0e6e-4a9a-9a1e-1f4c0d8b1a11';
  const tag = await generateUploadSessionTag(sessionId);

  assertEquals(await isUploadSessionTagValid(tag, sessionId), true);
  assertEquals(await isUploadSessionTagValid('', sessionId), false);
  assertEquals(await isUploadSessionTagValid(undefined, sessionId), false);
  assertEquals(
    await isUploadSessionTagValid(await generateUploadSessionTag('0b2d4f6a-1c3e-4b5d-8e7f-2a9c0b1d3e42'), sessionId),
    false,
  );

  assertEquals(await isUploadSessionTagValid('', undefined), false);
  assertEquals(await isUploadSessionTagValid(undefined), false);
  assertEquals(await isUploadSessionTagValid(tag), false);
});
