import { assertEquals, assertRejects, assertStringIncludes } from '@std/assert';

import { AppConfig } from '/lib/config.ts';
import { User } from '/lib/types.ts';
import { getDateRangeForCalendarView } from '/public/ts/utils/calendar.ts';

import { DAVModel } from './dav.ts';

const radicaleUrl = Deno.env.get('RADICALE_TEST_URL');

function vCalendar(uid: string, title: string, recurrence = ''): string {
  return `BEGIN:VCALENDAR\r
VERSION:2.0\r
PRODID:-//bewCloud//DAV tests//EN\r
BEGIN:VEVENT\r
UID:${uid}\r
DTSTAMP:20260901T000000Z\r
DTSTART:20260915T120000Z\r
DTEND:20260915T130000Z\r
SUMMARY:${title}\r
${recurrence ? `${recurrence}\r\n` : ''}END:VEVENT\r
END:VCALENDAR\r
`;
}

Deno.test({
  name: 'Radicale lists later occurrences and preserves the resource selected by UID',
  ignore: !radicaleUrl,
  fn: async () => {
    const config = await AppConfig.getCalendarConfig();
    const contacts = await AppConfig.getContactsConfig();
    const previousContactsUrl = contacts.cardDavUrl;
    const previousUrl = config.calDavUrl;
    contacts.cardDavUrl = radicaleUrl!;
    config.calDavUrl = radicaleUrl!;
    const { CalendarEventModel } = await import('./calendar.ts');
    const user = 'dav-test-' + crypto.randomUUID();
    const dav = new DAVModel(radicaleUrl!, user);
    const calendar = dav.collectionUrl('work');
    try {
      await dav.fetchCalendars();
      await dav.createCalendar(calendar, 'Work', '#123456');
      await dav.createObject(
        calendar + 'opaque',
        vCalendar('team meeting', 'Standup', 'RRULE:FREQ=DAILY;COUNT=3'),
        'calendar',
      );
      await dav.createObject(calendar + 'team%20meeting.ics', vCalendar('other', 'Other'), 'calendar');
      const events = await CalendarEventModel.list(user, ['work'], {
        dateRange: { start: new Date('2026-09-16'), end: new Date('2026-09-17') },
      });
      assertEquals(events.map((event) => [event.recurrenceMasterUid, event.startDate.toISOString()]), [
        ['team meeting', '2026-09-16T12:00:00.000Z'],
      ]);
      const selected = (await CalendarEventModel.get(user, 'work', 'team meeting'))!;
      assertEquals(selected.url, calendar + 'opaque');
      await CalendarEventModel.delete(user, selected.url, selected.etag);
      assertStringIncludes((await dav.fetchCalendarObjects(calendar))[0].data!, 'UID:other');
      const late = vCalendar('late', 'Evening').replace(
        'DTSTART:20260915T120000Z',
        'DTSTART;TZID=America/New_York:20260915T220000',
      )
        .replace('DTEND:20260915T130000Z', 'DTEND;TZID=America/New_York:20260915T230000');
      await dav.createObject(calendar + 'late.ics', late, 'calendar');
      const day = await CalendarEventModel.list(user, ['work'], {
        dateRange: getDateRangeForCalendarView('2026-09-15', 'day'),
      });
      assertEquals(day.some((event) => event.uid === 'late'), true);

      const book = dav.collectionUrl('contacts');
      await dav.createAddressBook(book, 'Family %20 & friends');
      assertEquals((await dav.fetchAddressBooks())[0].displayName, 'Family %20 & friends');
      const { default: importContacts } = await import('/pages/api/contacts/import.ts');
      const cards = Array.from(
        { length: 8 },
        (_, i) => `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:person-${i}\r\nFN:Person ${i}\r\nN:Person;${i};;;\r\nEND:VCARD`,
      );
      await dav.createObject(book + 'person-0.vcf', cards[0].replace('FN:Person 0', 'FN:Existing'), 'vcard');
      const request = new Request('http://localhost/api/contacts/import', {
        method: 'POST',
        body: JSON.stringify({ addressBookId: 'contacts', vCards: cards.join('\r\n') }),
      });
      const response = await importContacts.post!({
        request,
        user: { id: user } as User,
        match: new URLPattern({ pathname: '/api/contacts/import' }).exec(request.url)!,
        isRunningLocally: true,
      });
      const batch = await response.json();
      assertEquals(batch.success, false);
      assertEquals(batch.contacts.length, 8);
      assertStringIncludes(
        batch.contacts.find((contact: { uid: string }) => contact.uid === 'person-0').data,
        'FN:Existing',
      );
      await assertRejects(
        () => new DAVModel(radicaleUrl!, 'other').fetchVCards(book),
        Error,
        'Invalid DAV resource URL',
      );
    } finally {
      config.calDavUrl = previousUrl;
      contacts.cardDavUrl = previousContactsUrl;
      await dav.deleteObject(new URL('../', calendar).href);
    }
  },
});
