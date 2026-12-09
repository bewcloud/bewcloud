import { assertEquals, assertRejects } from '@std/assert';

import { DAVModel } from './dav.ts';

Deno.test('DAV accepts missing optional properties on reads and reports failed writes inside a 207', async () => {
  const dav = new DAVModel('https://radicale.test', 'user');
  const fetch = globalThis.fetch;
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(
        `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response>
      <d:href>/user/work/</d:href><d:propstat><d:prop><d:resourcetype><c:calendar/></d:resourcetype>
      <d:displayname>My%20Work</d:displayname></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
      <d:propstat><d:prop><d:getctag/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>
    </d:response></d:multistatus>`,
        { status: 207 },
      ),
    );
  try {
    assertEquals((await dav.fetchCalendars())[0].displayName, 'My Work');
    await assertRejects(() => dav.updateCalendar(dav.collectionUrl('work'), 'New name'), Error, '404');
  } finally {
    globalThis.fetch = fetch;
  }
});
