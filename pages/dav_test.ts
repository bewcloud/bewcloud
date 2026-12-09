import { assertEquals, assertMatch, assertRejects } from '@std/assert';
import { join } from '@std/path';
import xml2js from 'xml2js';

import { AppConfig } from '/lib/config.ts';
import { User } from '/lib/types.ts';
import routes from '/routes.ts';

import davPage from './dav.ts';

// Calls dav.ts's handler directly with an already-resolved `user`, bypassing routes.ts/DB auth.
const tempRootDir = await Deno.makeTempDir({ prefix: 'bewcloud-dav-test-' });
const config = await AppConfig.getConfig();
config.files.rootPath = tempRootDir;

function createMockUser(userId: string): User {
  return {
    id: userId,
    email: `${userId}@example.com`,
    hashed_password: 'unused-in-tests',
    subscription: { external: {}, expires_at: '', updated_at: '' },
    status: 'active',
    extra: { is_email_verified: true },
    created_at: new Date(),
  };
}

async function setUpUser(): Promise<{ user: User; userRootPath: string }> {
  const userId = crypto.randomUUID();
  const userRootPath = join(tempRootDir, userId);
  await Deno.mkdir(userRootPath, { recursive: true });
  return { user: createMockUser(userId), userRootPath };
}

async function callDav(
  method: string,
  filePath: string | undefined,
  user: User,
  init: RequestInit = {},
): Promise<Response> {
  const url = `http://localhost:8000/dav/${filePath ?? ''}`;
  const request = new Request(url, { method, ...init });
  const match = { pathname: { groups: { filePath } } } as unknown as URLPatternResult;

  return await davPage.catchAll!({ request, match, user, isRunningLocally: true });
}

const lockRequestBody =
  `<?xml version="1.0" encoding="utf-8"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype><D:owner><D:href>test-owner</D:href></D:owner></D:lockinfo>`;

async function lockPath(filePath: string, user: User, depth?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (depth) {
    headers.depth = depth;
  }
  return await callDav('LOCK', filePath, user, { body: lockRequestBody, headers });
}

function getLockTokenFromResponse(response: Response): string {
  const lockTokenHeader = response.headers.get('lock-token') || '';
  return lockTokenHeader.replace(/^<|>$/g, '');
}

Deno.test('that GET returns a file that exists', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'hello.txt'), 'hello world');

  const response = await callDav('GET', 'hello.txt', user);

  assertEquals(response.status, 200);
  assertEquals(await response.text(), 'hello world');
});

Deno.test('that GET downloads HTML files instead of rendering them', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'page.html'), '<script>alert(1)</script>');

  const response = await callDav('GET', 'page.html', user);

  assertEquals(response.status, 200);
  assertEquals(response.headers.get('content-disposition')?.startsWith('attachment;'), true);
  assertEquals(response.headers.get('content-security-policy')?.includes('sandbox'), true);
  await response.body?.cancel();
});

Deno.test('that GET returns 404 for a file that does not exist', async () => {
  const { user } = await setUpUser();

  const response = await callDav('GET', 'does-not-exist.txt', user);

  assertEquals(response.status, 404);
});

Deno.test('that PUT creates a new file', async () => {
  const { user, userRootPath } = await setUpUser();

  const response = await callDav('PUT', 'new-file.txt', user, { body: 'some content' });

  assertEquals(response.status, 201);
  assertEquals(await Deno.readTextFile(join(userRootPath, 'new-file.txt')), 'some content');
});

Deno.test('that DELETE removes a file that exists', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'to-delete.txt'), 'bye');

  const response = await callDav('DELETE', 'to-delete.txt', user);

  assertEquals(response.status, 204);

  let stillExists = true;
  try {
    await Deno.stat(join(userRootPath, 'to-delete.txt'));
  } catch {
    stillExists = false;
  }
  assertEquals(stillExists, false);
});

Deno.test('that DELETE returns 404 for a file that does not exist', async () => {
  const { user } = await setUpUser();

  const response = await callDav('DELETE', 'does-not-exist.txt', user);

  assertEquals(response.status, 404);
});

Deno.test('that MKCOL creates a new collection', async () => {
  const { user, userRootPath } = await setUpUser();

  const response = await callDav('MKCOL', 'new-folder', user);

  assertEquals(response.status, 201);
  const stat = await Deno.stat(join(userRootPath, 'new-folder'));
  assertEquals(stat.isDirectory, true);
});

Deno.test('that MKCOL returns 409 and does not create anything when the parent is missing', async () => {
  const { user, userRootPath } = await setUpUser();

  const response = await callDav('MKCOL', 'no-such-parent/new-folder', user);

  assertEquals(response.status, 409);

  let parentWasCreated = true;
  try {
    await Deno.stat(join(userRootPath, 'no-such-parent'));
  } catch {
    parentWasCreated = false;
  }
  assertEquals(parentWasCreated, false);
});

Deno.test('that MKCOL returns 405 for a resource that already exists (RFC4918 9.3.1)', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.mkdir(join(userRootPath, 'existing-folder'));

  const response = await callDav('MKCOL', 'existing-folder', user);

  assertEquals(response.status, 405);
});

Deno.test('that MKCOL rejects a request body with 415 Unsupported Media Type', async () => {
  const { user } = await setUpUser();

  const response = await callDav('MKCOL', 'new-folder', user, { body: '<not-a-valid-mkcol-body/>' });

  assertEquals(response.status, 415);
});

Deno.test('that DELETE recursively removes a non-empty directory', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.mkdir(join(userRootPath, 'folder', 'nested'), { recursive: true });
  await Deno.writeTextFile(join(userRootPath, 'folder', 'nested', 'file.txt'), 'content');

  const response = await callDav('DELETE', 'folder', user);

  assertEquals(response.status, 204);

  let stillExists = true;
  try {
    await Deno.stat(join(userRootPath, 'folder'));
  } catch {
    stillExists = false;
  }
  assertEquals(stillExists, false);
});

Deno.test('that COPY creates a new destination file and keeps the source', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'source.txt'), 'original content');

  const response = await callDav('COPY', 'source.txt', user, {
    headers: { destination: 'http://localhost:8000/dav/destination.txt' },
  });

  assertEquals(response.status, 201);
  assertEquals(await Deno.readTextFile(join(userRootPath, 'source.txt')), 'original content');
  assertEquals(await Deno.readTextFile(join(userRootPath, 'destination.txt')), 'original content');
});

Deno.test('that MOVE moves a file to a new destination', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'source.txt'), 'original content');

  const response = await callDav('MOVE', 'source.txt', user, {
    headers: { destination: 'http://localhost:8000/dav/destination.txt' },
  });

  assertEquals(response.status, 201);
  assertEquals(await Deno.readTextFile(join(userRootPath, 'destination.txt')), 'original content');

  let sourceStillExists = true;
  try {
    await Deno.stat(join(userRootPath, 'source.txt'));
  } catch {
    sourceStillExists = false;
  }
  assertEquals(sourceStillExists, false);
});

Deno.test('that MOVE works when the Destination header keeps the /dav/ prefix (regression for #155)', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.mkdir(join(userRootPath, 'Choraufnahmen'));
  await Deno.writeTextFile(join(userRootPath, 'Choraufnahmen', 'Noten'), 'sheet music');

  const response = await callDav('MOVE', 'Choraufnahmen/Noten', user, {
    headers: { destination: 'https://storage.yukis.eu/dav/Choraufnahmen/Noten2' },
  });

  assertEquals(response.status, 201);
  assertEquals(await Deno.readTextFile(join(userRootPath, 'Choraufnahmen', 'Noten2')), 'sheet music');
});

Deno.test('that COPY/MOVE return 404 when the source does not exist', async () => {
  const { user } = await setUpUser();

  const copyResponse = await callDav('COPY', 'does-not-exist.txt', user, {
    headers: { destination: 'http://localhost:8000/dav/destination.txt' },
  });
  assertEquals(copyResponse.status, 404);

  const moveResponse = await callDav('MOVE', 'does-not-exist.txt', user, {
    headers: { destination: 'http://localhost:8000/dav/destination.txt' },
  });
  assertEquals(moveResponse.status, 404);
});

Deno.test("that COPY/MOVE return 409 when the destination's parent collection does not exist", async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'source.txt'), 'content');

  const copyResponse = await callDav('COPY', 'source.txt', user, {
    headers: { destination: 'http://localhost:8000/dav/no-such-folder/destination.txt' },
  });
  assertEquals(copyResponse.status, 409);

  const moveResponse = await callDav('MOVE', 'source.txt', user, {
    headers: { destination: 'http://localhost:8000/dav/no-such-folder/destination.txt' },
  });
  assertEquals(moveResponse.status, 409);
});

Deno.test('that COPY of a directory recursively copies its contents by default', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.mkdir(join(userRootPath, 'source', 'nested'), { recursive: true });
  await Deno.writeTextFile(join(userRootPath, 'source', 'file.txt'), 'top-level');
  await Deno.writeTextFile(join(userRootPath, 'source', 'nested', 'inner.txt'), 'nested');

  const response = await callDav('COPY', 'source', user, {
    headers: { destination: 'http://localhost:8000/dav/destination' },
  });

  assertEquals(response.status, 201);
  assertEquals(await Deno.readTextFile(join(userRootPath, 'destination', 'file.txt')), 'top-level');
  assertEquals(await Deno.readTextFile(join(userRootPath, 'destination', 'nested', 'inner.txt')), 'nested');
});

Deno.test('that COPY of a directory with Depth: 0 only creates the destination collection', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.mkdir(join(userRootPath, 'source'));
  await Deno.writeTextFile(join(userRootPath, 'source', 'file.txt'), 'content');

  const response = await callDav('COPY', 'source', user, {
    headers: { destination: 'http://localhost:8000/dav/destination', depth: '0' },
  });

  assertEquals(response.status, 201);
  const destinationEntries = [...Deno.readDirSync(join(userRootPath, 'destination'))];
  assertEquals(destinationEntries.length, 0);
});

Deno.test('that COPY/MOVE onto an existing destination collection replace it (RFC4918 8.8.4)', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'source.txt'), 'new content');
  await Deno.mkdir(join(userRootPath, 'destination'));
  await Deno.writeTextFile(join(userRootPath, 'destination', 'stale.txt'), 'stale');

  const response = await callDav('COPY', 'source.txt', user, {
    headers: { destination: 'http://localhost:8000/dav/destination' },
  });

  assertEquals(response.status, 204);
  const stat = await Deno.stat(join(userRootPath, 'destination'));
  assertEquals(stat.isFile, true);
});

Deno.test('that MOVE of a directory moves all of its contents', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.mkdir(join(userRootPath, 'source', 'nested'), { recursive: true });
  await Deno.writeTextFile(join(userRootPath, 'source', 'nested', 'inner.txt'), 'nested');

  const response = await callDav('MOVE', 'source', user, {
    headers: { destination: 'http://localhost:8000/dav/destination' },
  });

  assertEquals(response.status, 201);
  assertEquals(await Deno.readTextFile(join(userRootPath, 'destination', 'nested', 'inner.txt')), 'nested');
});

Deno.test('that COPY/MOVE respect "Overwrite: F" and fail with 412 without touching the destination', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'source.txt'), 'new content');
  await Deno.writeTextFile(join(userRootPath, 'destination.txt'), 'existing content');

  const response = await callDav('COPY', 'source.txt', user, {
    headers: {
      destination: 'http://localhost:8000/dav/destination.txt',
      overwrite: 'F',
    },
  });

  assertEquals(response.status, 412);
  assertEquals(await Deno.readTextFile(join(userRootPath, 'destination.txt')), 'existing content');
});

Deno.test('that COPY/MOVE allow overwriting an existing destination by default and return 204', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'source.txt'), 'new content');
  await Deno.writeTextFile(join(userRootPath, 'destination.txt'), 'existing content');

  const response = await callDav('COPY', 'source.txt', user, {
    headers: { destination: 'http://localhost:8000/dav/destination.txt' },
  });

  assertEquals(response.status, 204);
  assertEquals(await Deno.readTextFile(join(userRootPath, 'destination.txt')), 'new content');
});

Deno.test('that LOCK on an existing file succeeds and returns a lock token', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'file.txt'), 'content');

  const response = await lockPath('file.txt', user);

  assertEquals(response.status, 200);
  assertMatch(getLockTokenFromResponse(response), /^opaquelocktoken:/);
});

Deno.test('that LOCK on a resource that does not exist returns 404', async () => {
  const { user } = await setUpUser();

  const response = await lockPath('does-not-exist.txt', user);

  assertEquals(response.status, 404);
});

Deno.test('that LOCK on an already-locked resource returns 423 without a matching token', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'file.txt'), 'content');
  await lockPath('file.txt', user);

  const response = await lockPath('file.txt', user);

  assertEquals(response.status, 423);
});

Deno.test('that a LOCK refresh (empty body + matching If token) keeps the same token', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'file.txt'), 'content');
  const firstResponse = await lockPath('file.txt', user);
  const token = getLockTokenFromResponse(firstResponse);

  const refreshResponse = await callDav('LOCK', 'file.txt', user, { headers: { if: `(<${token}>)` } });

  assertEquals(refreshResponse.status, 200);
  assertEquals(getLockTokenFromResponse(refreshResponse), token);
});

Deno.test('that UNLOCK releases a lock, allowing it to be locked again', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'file.txt'), 'content');
  const lockResponse = await lockPath('file.txt', user);
  const token = getLockTokenFromResponse(lockResponse);

  const unlockResponse = await callDav('UNLOCK', 'file.txt', user, { headers: { 'lock-token': `<${token}>` } });
  assertEquals(unlockResponse.status, 204);

  const secondLockResponse = await lockPath('file.txt', user);
  assertEquals(secondLockResponse.status, 200);
});

Deno.test('that UNLOCK with a wrong or missing token returns 409', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'file.txt'), 'content');
  await lockPath('file.txt', user);

  const wrongTokenResponse = await callDav('UNLOCK', 'file.txt', user, {
    headers: { 'lock-token': '<opaquelocktoken:wrong>' },
  });
  assertEquals(wrongTokenResponse.status, 409);

  const missingTokenResponse = await callDav('UNLOCK', 'file.txt', user);
  assertEquals(missingTokenResponse.status, 409);
});

Deno.test('that PUT/DELETE on a locked file are blocked without a token and allowed with it', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'file.txt'), 'content');
  const lockResponse = await lockPath('file.txt', user);
  const token = getLockTokenFromResponse(lockResponse);

  const blockedPut = await callDav('PUT', 'file.txt', user, { body: 'new content' });
  assertEquals(blockedPut.status, 423);

  const allowedPut = await callDav('PUT', 'file.txt', user, {
    body: 'new content',
    headers: { if: `(<${token}>)` },
  });
  assertEquals(allowedPut.status, 201);

  await callDav('UNLOCK', 'file.txt', user, { headers: { 'lock-token': `<${token}>` } });
  const secondLock = await lockPath('file.txt', user);
  const secondToken = getLockTokenFromResponse(secondLock);

  const blockedDelete = await callDav('DELETE', 'file.txt', user);
  assertEquals(blockedDelete.status, 423);

  const allowedDelete = await callDav('DELETE', 'file.txt', user, { headers: { if: `(<${secondToken}>)` } });
  assertEquals(allowedDelete.status, 204);
});

Deno.test('that MOVE/COPY are blocked when source or destination is locked, and allowed with the token', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'source.txt'), 'content');
  await Deno.writeTextFile(join(userRootPath, 'destination.txt'), 'existing');
  const destinationLock = await lockPath('destination.txt', user);
  const destinationToken = getLockTokenFromResponse(destinationLock);

  const blockedCopy = await callDav('COPY', 'source.txt', user, {
    headers: { destination: 'http://localhost:8000/dav/destination.txt' },
  });
  assertEquals(blockedCopy.status, 423);

  const allowedCopy = await callDav('COPY', 'source.txt', user, {
    headers: {
      destination: 'http://localhost:8000/dav/destination.txt',
      if: `(<${destinationToken}>)`,
    },
  });
  assertEquals(allowedCopy.status, 204);
});

Deno.test('that a Depth: infinity lock on a directory blocks operations on files within it', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.mkdir(join(userRootPath, 'folder'));
  await Deno.writeTextFile(join(userRootPath, 'folder', 'nested.txt'), 'content');
  const folderLock = await lockPath('folder', user, 'infinity');
  const folderToken = getLockTokenFromResponse(folderLock);

  const blockedDelete = await callDav('DELETE', 'folder/nested.txt', user);
  assertEquals(blockedDelete.status, 423);

  const allowedDelete = await callDav('DELETE', 'folder/nested.txt', user, {
    headers: { if: `(<${folderToken}>)` },
  });
  assertEquals(allowedDelete.status, 204);
});

Deno.test('that a Depth: 0 lock on a directory does not block operations on files within it', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.mkdir(join(userRootPath, 'folder'));
  await Deno.writeTextFile(join(userRootPath, 'folder', 'nested.txt'), 'content');
  await lockPath('folder', user, '0');

  const response = await callDav('DELETE', 'folder/nested.txt', user);

  assertEquals(response.status, 204);
});

Deno.test('that acquiring a lock within an already Depth: infinity-locked ancestor is blocked', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.mkdir(join(userRootPath, 'folder'));
  await Deno.writeTextFile(join(userRootPath, 'folder', 'nested.txt'), 'content');
  await lockPath('folder', user, 'infinity');

  const response = await lockPath('folder/nested.txt', user);

  assertEquals(response.status, 423);
});

Deno.test('that a Depth: infinity lock can be refreshed indirectly via a member URI', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.mkdir(join(userRootPath, 'folder'));
  await Deno.writeTextFile(join(userRootPath, 'folder', 'nested.txt'), 'content');
  const folderLock = await lockPath('folder', user, 'infinity');
  const folderToken = getLockTokenFromResponse(folderLock);

  const refreshResponse = await callDav('LOCK', 'folder/nested.txt', user, {
    headers: { if: `(<${folderToken}>)` },
  });

  assertEquals(refreshResponse.status, 200);
  assertEquals(getLockTokenFromResponse(refreshResponse), folderToken);
});

Deno.test('that OPTIONS advertises class 2 (locking) and the actually-supported methods', async () => {
  const { user } = await setUpUser();

  const response = await callDav('OPTIONS', undefined, user);

  assertEquals(response.status, 200);
  assertEquals(response.headers.get('dav'), '1, 2');
  assertEquals(
    response.headers.get('allow'),
    'OPTIONS, GET, HEAD, PUT, DELETE, COPY, MOVE, MKCOL, PROPFIND, LOCK, UNLOCK',
  );
});

Deno.test('that PROPFIND returns 207 for an existing directory and 404 for a missing one', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'file-in-root.txt'), 'content');

  const foundResponse = await callDav('PROPFIND', undefined, user, { headers: { depth: '1' } });
  assertEquals(foundResponse.status, 207);

  const notFoundResponse = await callDav('PROPFIND', 'does-not-exist', user, { headers: { depth: '1' } });
  assertEquals(notFoundResponse.status, 404);
});

Deno.test('that PROPFIND with non-well-formed XML returns 400', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'file.txt'), 'content');

  const response = await callDav('PROPFIND', 'file.txt', user, { body: '<foo>' });

  assertEquals(response.status, 400);
});

Deno.test('that PROPFIND with an invalid empty namespace declaration returns 400', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.writeTextFile(join(userRootPath, 'file.txt'), 'content');

  const response = await callDav('PROPFIND', 'file.txt', user, {
    body: '<D:propfind xmlns:D="DAV:"><D:prop><bar:foo xmlns:bar=""/></D:prop></D:propfind>',
  });

  assertEquals(response.status, 400);
});

async function getRcloneListing(filePath: string, user: User, depth: '0' | '1' = '1') {
  // rclone's Fastmail backend sends an empty PROPFIND body.
  const response = await callDav('PROPFIND', filePath, user, { headers: { depth } });
  assertEquals(response.status, 207);
  const { multistatus } = await xml2js.parseStringPromise(await response.text(), {
    tagNameProcessors: [xml2js.processors.stripPrefix],
    xmlns: true,
  });
  assertEquals(multistatus.$ns.uri, 'DAV:');
  const properties: Record<string, any> = {};
  for (const { href, propstat } of multistatus.response) {
    const path = decodeURIComponent(new URL(href[0]._, 'http://localhost:8000').pathname);
    assertEquals(Object.hasOwn(properties, path), false, `Duplicate PROPFIND entry for ${path}`);
    for (const { prop, status } of propstat) {
      if (status[0]._ === 'HTTP/1.1 200 OK') properties[path] = prop[0];
    }
  }
  return properties;
}

Deno.test('that an empty rclone PROPFIND lists encoded paths, file sizes and modification times', async () => {
  const { user, userRootPath } = await setUpUser();
  await Deno.mkdir(join(userRootPath, "Band's demos"));
  const file = join(userRootPath, "Band's demos", 'mix #1.txt');
  await Deno.writeTextFile(file, 'música');
  const modified = new Date('2025-10-17T19:41:00Z');
  await Deno.utime(file, modified, modified);

  const properties = await getRcloneListing('Band%27s%20demos', user);
  const folder = "/dav/Band's demos/";
  const track = folder + 'mix #1.txt';
  assertEquals(Object.keys(properties).sort(), [folder, track]);
  assertEquals(properties[folder].resourcetype[0].collection[0].$ns.uri, 'DAV:');
  assertEquals(properties[track].resourcetype[0].collection, undefined);
  assertEquals(properties[track].getcontentlength[0]._, '7');
  assertEquals(properties[track].getlastmodified[0]._, modified.toUTCString());
});

Deno.test('that rclone can walk nested WebDAV collections one level at a time', async () => {
  const { user, userRootPath } = await setUpUser();
  const sessionDir = join(userRootPath, 'Studio', 'Session #1');
  await Deno.mkdir(join(sessionDir, 'Empty'), { recursive: true });
  await Deno.writeTextFile(join(sessionDir, 'take.txt'), 'first take');

  const studio = '/dav/Studio/';
  const session = studio + 'Session #1/';
  const sessionPath = 'Studio/Session%20%231';
  const parent = await getRcloneListing('Studio', user);
  assertEquals(Object.keys(parent).sort(), [studio, session]);
  assertEquals(parent[session].resourcetype[0].collection[0].$ns.uri, 'DAV:');

  assertEquals(Object.keys(await getRcloneListing(sessionPath, user, '0')), [session]);
  const children = await getRcloneListing(sessionPath + '/', user);
  assertEquals(Object.keys(children).sort(), [session, session + 'Empty/', session + 'take.txt']);
  assertEquals(children[session + 'Empty/'].resourcetype[0].collection[0].$ns.uri, 'DAV:');
  assertEquals(Object.keys(await getRcloneListing(sessionPath + '/Empty/', user)), [session + 'Empty/']);
});

function isRcloneInstalled(): boolean {
  try {
    new Deno.Command('rclone', { args: ['version'], stdout: 'null', stderr: 'null' }).outputSync();
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

Deno.test({
  name: 'that rclone bisync propagates file changes and nested directory renames across runs',
  ignore: !isRcloneInstalled(),
  fn: async () => {
    const { user, userRootPath } = await setUpUser();
    const workspace = await Deno.makeTempDir();
    try {
      const local = join(workspace, 'local');
      const remote = join(userRootPath, "Band's demos");
      const drafts = join('Drafts', 'Session #1');
      const masters = join('Masters', 'Session #1');
      const renamedDrafts = join('Drafts', 'Session #2');
      await Deno.mkdir(join(local, drafts), { recursive: true });
      await Deno.mkdir(join(remote, masters), { recursive: true });
      await Deno.writeTextFile(join(local, drafts, 'take.txt'), 'rough cut');
      await Deno.writeTextFile(join(remote, masters, 'take.txt'), 'master');
      await Deno.writeTextFile(join(local, 'lyrics.txt'), 'verse');
      await Deno.writeTextFile(join(remote, 'mix #1.txt'), 'demo');

      await using server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, (request) => {
        const match = routes.dav.pattern.exec(request.url);
        return match
          ? davPage.catchAll!({ request, match, user, isRunningLocally: true })
          : new Response(null, { status: 404 });
      });
      const bisync = async (...flags: string[]) => {
        const { code, stderr } = await new Deno.Command('rclone', {
          args: [
            'bisync',
            '-vc',
            ":webdav:/Band's demos/",
            local,
            ...flags,
            `--webdav-url=http://127.0.0.1:${server.addr.port}/dav/`,
            '--webdav-vendor=fastmail',
            '--config=',
            `--workdir=${join(workspace, 'bisync')}`,
            '--retries=1',
            '--low-level-retries=1',
          ],
          clearEnv: true,
          env: { PATH: Deno.env.get('PATH')!, HOME: workspace },
          signal: AbortSignal.timeout(30_000),
        }).output();
        assertEquals(code, 0, new TextDecoder().decode(stderr));
      };

      await bisync('--resync');
      assertEquals(await Deno.readTextFile(join(remote, 'lyrics.txt')), 'verse');
      assertEquals(await Deno.readTextFile(join(local, 'mix #1.txt')), 'demo');
      assertEquals(await Deno.readTextFile(join(remote, drafts, 'take.txt')), 'rough cut');
      assertEquals(await Deno.readTextFile(join(local, masters, 'take.txt')), 'master');

      await Deno.rename(join(local, drafts), join(local, renamedDrafts));
      await Deno.writeTextFile(join(remote, masters, 'take.txt'), 'remastered');
      await Deno.writeTextFile(join(remote, 'mix #1.txt'), 'final mix');
      await Deno.remove(join(local, 'lyrics.txt'));
      await bisync();
      assertEquals(await Deno.readTextFile(join(local, 'mix #1.txt')), 'final mix');
      await assertRejects(() => Deno.stat(join(remote, 'lyrics.txt')), Deno.errors.NotFound);
      assertEquals(await Deno.readTextFile(join(remote, renamedDrafts, 'take.txt')), 'rough cut');
      await assertRejects(() => Deno.stat(join(remote, drafts, 'take.txt')), Deno.errors.NotFound);
      assertEquals(await Deno.readTextFile(join(local, masters, 'take.txt')), 'remastered');
    } finally {
      await Deno.remove(workspace, { recursive: true });
      await Deno.remove(userRootPath, { recursive: true });
    }
  },
});
