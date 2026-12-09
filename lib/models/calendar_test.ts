import { assertEquals } from '@std/assert';

import { CalendarEventModel } from './calendar.ts';
import { DAVModel } from './dav.ts';

Deno.test('calendar UID lookup verifies the master UID and collection before returning a mutation target', async () => {
  const fetch = DAVModel.prototype.fetchCalendarObjects;
  try {
    DAVModel.prototype.fetchCalendarObjects = (calendar, options) => {
      assertEquals(options?.uid, 'meeting');
      const resource = (url: string, uid: string) => ({
        url,
        data: `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:${uid}\nSUMMARY:${uid}\nEND:VEVENT\nEND:VCALENDAR`,
      });
      return Promise.resolve([
        resource(calendar + 'meeting.ics', 'meeting-extra'),
        resource(new URL('../another/opaque', calendar).href, 'meeting'),
        resource(calendar + 'opaque', 'meeting'),
      ]);
    };
    const selected = (await CalendarEventModel.get('user', 'calendar', 'meeting'))!;
    assertEquals(new URL(selected.url).pathname, '/user/calendar/opaque');
    assertEquals(selected.uid, 'meeting');
  } finally {
    DAVModel.prototype.fetchCalendarObjects = fetch;
  }
});
