import { Calendar, CalendarEvent, CalendarEventAttendee, CalendarEventReminder } from '/lib/models/calendar.ts';

export const CALENDAR_COLOR_OPTIONS = [
  'bg-red-700',
  'bg-red-950',
  'bg-orange-700',
  'bg-orange-950',
  'bg-amber-700',
  'bg-yellow-800',
  'bg-lime-700',
  'bg-lime-950',
  'bg-green-700',
  'bg-emerald-800',
  'bg-teal-700',
  'bg-cyan-700',
  'bg-sky-800',
  'bg-blue-900',
  'bg-indigo-700',
  'bg-violet-700',
  'bg-purple-800',
  'bg-fuchsia-700',
  'bg-pink-800',
  'bg-rose-700',
  'bg-gray-700',
] as const;

const CALENDAR_COLOR_OPTIONS_HEX = [
  '#B51E1F',
  '#450A0A',
  '#BF4310',
  '#431407',
  '#B0550F',
  '#834F13',
  '#4D7D16',
  '#1A2E05',
  '#148041',
  '#066048',
  '#107873',
  '#0E7490',
  '#075985',
  '#1E3A89',
  '#423BCA',
  '#6A2BD9',
  '#6923A9',
  '#9D21B1',
  '#9C174D',
  '#BC133D',
  '#384354',
] as const;

const VCALENDAR_EVENT_STATUSES = {
  scheduled: 'CONFIRMED',
  pending: 'TENTATIVE',
  canceled: 'CANCELLED',
} as const;

export function getColorAsHex(
  calendarColor: (typeof CALENDAR_COLOR_OPTIONS)[number],
): (typeof CALENDAR_COLOR_OPTIONS_HEX)[number] {
  const colorIndex = CALENDAR_COLOR_OPTIONS.findIndex((color) => color === calendarColor);

  return CALENDAR_COLOR_OPTIONS_HEX[colorIndex] || '#384354';
}

export function getIdFromVEvent(vEvent: string): string {
  const uid = unfoldCalendarLines(vEvent).find((line) => /^UID[:;]/i.test(line));
  return uid ? getSafelyUnescapedTextFromVCalendar(uid.slice(uid.indexOf(':') + 1).trim()) : crypto.randomUUID();
}

export function splitTextIntoVEvents(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const vEvents: string[] = [];
  const currentVEvent: string[] = [];
  let hasFoundBeginVEvent = false;

  for (const line of lines) {
    if (line.startsWith('BEGIN:VEVENT')) {
      hasFoundBeginVEvent = true;
    }

    if (!hasFoundBeginVEvent) {
      continue;
    }

    currentVEvent.push(line);

    if (line.startsWith('END:VEVENT')) {
      vEvents.push(currentVEvent.join('\n'));
      currentVEvent.length = 0;
      hasFoundBeginVEvent = false;
    }
  }

  return vEvents;
}

export function calendarTimezones(ics: string): string[] {
  return ics.match(/^BEGIN:VTIMEZONE\r?$[\s\S]*?^END:VTIMEZONE\r?$/gm) || [];
}

export function wrapCalendar(components: string[]): string {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//bewCloud//Calendar//EN', ...components, 'END:VCALENDAR']
    .join('\n').replace(/\r?\n/g, '\r\n');
}

export function* calendarResources(ics: string): Generator<string> {
  const zones = new Map(calendarTimezones(ics).map((zone) => [/^TZID:(.+)$/m.exec(zone)?.[1].trim(), zone]));
  for (const events of Map.groupBy(splitTextIntoVEvents(ics), getIdFromVEvent).values()) {
    const referenced = new Set<string>();
    for (const event of events) {
      for (const match of event.replace(/\r?\n[ \t]/g, '').matchAll(/;TZID=(?:"([^"]+)"|([^;:\r\n]+))/gi)) {
        const zone = zones.get(match[1] || match[2]);
        if (zone) referenced.add(zone);
      }
    }
    yield wrapCalendar([...referenced, ...events]);
  }
}

export function getDateRangeForCalendarView(
  calendarStartDate: string,
  calendarView: 'day' | 'week' | 'month',
): { start: Date; end: Date } {
  const dateRange = { start: new Date(calendarStartDate), end: new Date(calendarStartDate) };

  if (calendarView === 'month') {
    const weeks = getWeeksForMonth(dateRange.start);
    dateRange.start = weeks[0][0].date;
    dateRange.end = new Date(weeks.at(-1)!.at(-1)!.date);
  } else if (calendarView === 'week') {
    dateRange.start.setUTCDate(dateRange.start.getUTCDate() - (dateRange.start.getUTCDay() + 6) % 7);
    dateRange.end = new Date(dateRange.start);
    dateRange.end.setUTCDate(dateRange.end.getUTCDate() + 6);
  }

  // Radicale filters by instant, while the grid also displays local and all-day dates.
  dateRange.start.setUTCDate(dateRange.start.getUTCDate() - 1);
  dateRange.end.setUTCDate(dateRange.end.getUTCDate() + 2);

  return dateRange;
}

function getVCalendarAttendeeStatus(status: CalendarEventAttendee['status']) {
  if (status === 'accepted' || status === 'rejected') {
    return status.toUpperCase();
  }

  return `NEEDS-ACTION`;
}

function getAttendeeStatusFromVCalendar(
  status: 'NEEDS-ACTION' | 'ACCEPTED' | 'REJECTED',
): CalendarEventAttendee['status'] {
  if (status === 'ACCEPTED' || status === 'REJECTED') {
    return status.toLowerCase() as CalendarEventAttendee['status'];
  }

  return 'invited';
}

export function getVCalendarDate(date: Date | string) {
  return new Date(date).toISOString().substring(0, 19).replaceAll('-', '').replaceAll(':', '');
}

export function parseCalendarInputDate(value: string): Date {
  // Calendar forms represent wall-clock time using UTC fields, independent of the browser's timezone.
  return new Date(`${value}Z`);
}

function unfoldCalendarLines(text: string): string[] {
  return text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/).filter(Boolean);
}

function getSafelyEscapedTextForVCalendar(text: string) {
  return text.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll(',', '\\,').replaceAll(';', '\\;');
}

function getSafelyUnescapedTextFromVCalendar(text: string) {
  return text.replace(/\\([\\,;nN])/g, (_, value: string) => value.toLowerCase() === 'n' ? '\n' : value);
}

function durationMilliseconds(value: string): number | undefined {
  const match = /^\+?P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/.exec(value);
  if (!match || !match.slice(1).some(Boolean)) return undefined;
  const [weeks, days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part || 0));
  return ((((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

export function generateVCalendar(
  events: CalendarEvent[],
  createdDate: Date = new Date(),
): string {
  const vCalendarText = events.map((event) => generateVEvent(event, createdDate)).join('\n');

  return `BEGIN:VCALENDAR\nVERSION:2.0\nCALSCALE:GREGORIAN\n${vCalendarText}\nEND:VCALENDAR`.split('\n').map((line) =>
    line.trimEnd()
  ).filter(
    Boolean,
  ).join('\n');
}

export function generateVEvent(calendarEvent: CalendarEvent, createdDate: Date = new Date()): string {
  const vEventText = `BEGIN:VEVENT
DTSTAMP:${getVCalendarDate(createdDate)}
${
    calendarEvent.isAllDay
      ? `DTSTART;VALUE=DATE:${getVCalendarDate(calendarEvent.startDate).substring(0, 8)}`
      : `DTSTART:${getVCalendarDate(calendarEvent.startDate)}`
  }
${
    calendarEvent.isAllDay
      ? `DTEND;VALUE=DATE:${getVCalendarDate(calendarEvent.endDate).substring(0, 8)}`
      : `DTEND:${getVCalendarDate(calendarEvent.endDate)}`
  }
ORGANIZER;CN=:mailto:${calendarEvent.organizerEmail}
SUMMARY:${getSafelyEscapedTextForVCalendar(calendarEvent.title)}
TRANSP:${calendarEvent.transparency.toUpperCase()}
${calendarEvent.status ? `STATUS:${VCALENDAR_EVENT_STATUSES[calendarEvent.status]}` : ''}
UID:${getSafelyEscapedTextForVCalendar(calendarEvent.uid || '')}
${calendarEvent.isRecurring && calendarEvent.recurringRrule ? `RRULE:${calendarEvent.recurringRrule}` : ''}
${calendarEvent.sequence && calendarEvent.sequence > 0 ? `SEQUENCE:${calendarEvent.sequence}` : 'SEQUENCE:0'}
CREATED:${getVCalendarDate(createdDate)}
LAST-MODIFIED:${getVCalendarDate(createdDate)}
${
    calendarEvent.description
      ? `DESCRIPTION:${getSafelyEscapedTextForVCalendar(calendarEvent.description.replaceAll('\r', ''))}`
      : ''
  }
${calendarEvent.location ? `LOCATION:${getSafelyEscapedTextForVCalendar(calendarEvent.location)}` : ''}
${calendarEvent.eventUrl ? `URL:${calendarEvent.eventUrl.replace(/[\r\n]/g, encodeURIComponent)}` : ''}
${
    calendarEvent.attendees?.map((attendee) =>
      `ATTENDEE;PARTSTAT=${getVCalendarAttendeeStatus(attendee.status)};CN=${
        getSafelyEscapedTextForVCalendar(attendee.name || '')
      }:mailto:${attendee.email}`
    ).join('\n') || ''
  }
${
    calendarEvent.reminders?.map((reminder) =>
      `BEGIN:VALARM
ACTION:${reminder.type.toUpperCase()}
${
        reminder.description
          ? `DESCRIPTION:${getSafelyEscapedTextForVCalendar(reminder.description.replaceAll('\r', ''))}`
          : ''
      }
TRIGGER;VALUE=DATE-TIME:${getVCalendarDate(reminder.startDate)}
${reminder.uid ? `UID:${reminder.uid}` : ''}
${reminder.acknowledgedAt ? `ACKNOWLEDGED:${getVCalendarDate(reminder.acknowledgedAt)}` : ''}
END:VALARM`
    ).join('\n') || ''
  }
END:VEVENT`;

  return vEventText.split('\n').map((line) => line.trimEnd()).filter(Boolean).join('\n');
}

function editedDateProperty(name: 'DTSTART' | 'DTEND', date: Date, allDay: boolean, source = ''): string {
  const value = getVCalendarDate(date);
  if (allDay) return name + ';VALUE=DATE:' + value.slice(0, 8);

  const separator = source.lastIndexOf(':');
  const original = source.slice(separator + 1);
  // The form edits the original wall-clock fields. Keep their timezone when writing them back.
  if (!original.includes('T')) return name + ':' + value;
  const parameters = source.slice(source.search(/[:;]/), separator);
  return name + parameters + ':' + value + (original.endsWith('Z') ? 'Z' : '');
}

export function updateIcs(
  ics: string,
  event: CalendarEvent,
): string {
  const lines = unfoldCalendarLines(ics);

  let replacedTitle = false;
  let replacedStartDate = false;
  let replacedEndDate = false;
  let replacedStatus = false;
  let replacedDescription = false;
  let replacedEventUrl = false;
  let replacedLocation = false;
  let replacedTransparency = false;
  let replacedLastModified = false;
  let start = lines.indexOf('BEGIN:VEVENT');
  let end = lines.indexOf('END:VEVENT', start);
  if (start < 0 || end < 0) throw new Error('Missing VEVENT');
  // Detached occurrences may precede the master in calendars written by other clients.
  for (let from = start, to = end; from >= 0 && to >= 0;) {
    if (!lines.slice(from + 1, to).some((line) => /^RECURRENCE-ID[:;]/i.test(line))) {
      start = from;
      end = to;
      break;
    }
    from = lines.indexOf('BEGIN:VEVENT', to + 1);
    to = lines.indexOf('END:VEVENT', from);
  }
  let depth = 0;
  const eventLines = lines.slice(start + 1, end);
  const originalStart = eventLines.find((line) => /^DTSTART[:;]/.test(line));
  const lastModifiedDate = new Date();
  const updatedIcsLines = eventLines.map((line) => {
    if (line.startsWith('END:')) {
      depth--;
      return line;
    }
    if (line.startsWith('BEGIN:')) depth++;
    if (depth) return line;

    if (line.startsWith('SUMMARY:') && event.title && !replacedTitle) {
      replacedTitle = true;
      return `SUMMARY:${getSafelyEscapedTextForVCalendar(event.title)}`;
    }

    if ((line.startsWith('DTSTART:') || line.startsWith('DTSTART;')) && event.startDate && !replacedStartDate) {
      replacedStartDate = true;
      return editedDateProperty('DTSTART', event.startDate, event.isAllDay, line);
    }

    if (
      (line.startsWith('DTEND:') || line.startsWith('DTEND;') || line.startsWith('DURATION:')) && event.endDate &&
      !replacedEndDate
    ) {
      replacedEndDate = true;
      if (line.startsWith('DURATION:') && originalStart) {
        const wasAllDay = /:\d{8}$/.test(originalStart);
        const length = durationMilliseconds(line.slice('DURATION:'.length));
        const expectedEnd = length === undefined ? undefined : new Date(event.startDate).getTime() + length;
        if (wasAllDay === Boolean(event.isAllDay) && new Date(event.endDate).getTime() === expectedEnd) {
          return line;
        }
      }
      return editedDateProperty(
        'DTEND',
        event.endDate,
        event.isAllDay,
        line.startsWith('DTEND') ? line : originalStart,
      );
    }

    if (line.startsWith('STATUS:') && event.status && !replacedStatus) {
      replacedStatus = true;
      return `STATUS:${VCALENDAR_EVENT_STATUSES[event.status]}`;
    }

    if (line.startsWith('DESCRIPTION:') && event.description && !replacedDescription) {
      replacedDescription = true;
      return `DESCRIPTION:${getSafelyEscapedTextForVCalendar(event.description.replaceAll('\r', ''))}`;
    }

    if (line.startsWith('URL:') && event.eventUrl && !replacedEventUrl) {
      replacedEventUrl = true;
      return `URL:${event.eventUrl.replace(/[\r\n]/g, encodeURIComponent)}`;
    }

    if (line.startsWith('LOCATION:') && event.location && !replacedLocation) {
      replacedLocation = true;
      return `LOCATION:${getSafelyEscapedTextForVCalendar(event.location)}`;
    }

    if (line.startsWith('TRANSP:') && event.transparency && !replacedTransparency) {
      replacedTransparency = true;
      return `TRANSP:${getSafelyEscapedTextForVCalendar(event.transparency.toUpperCase())}`;
    }

    if (line.startsWith('LAST-MODIFIED:') && !replacedLastModified) {
      replacedLastModified = true;
      return `LAST-MODIFIED:${getVCalendarDate(lastModifiedDate)}`;
    }

    return line;
  });

  if (!replacedEndDate && event.endDate && replacedStartDate) {
    const impliedEnd = new Date(event.startDate).getTime() + (event.isAllDay ? 86_400_000 : 0);
    if (new Date(event.endDate).getTime() !== impliedEnd) {
      const startIndex = updatedIcsLines.findIndex((line) => /^DTSTART[:;]/.test(line));
      updatedIcsLines.splice(
        startIndex + 1,
        0,
        editedDateProperty('DTEND', event.endDate, event.isAllDay, originalStart),
      );
    }
  }

  if (!replacedStatus && event.status) {
    updatedIcsLines.push(`STATUS:${VCALENDAR_EVENT_STATUSES[event.status]}`);
  }

  if (!replacedDescription && event.description) {
    updatedIcsLines.push(`DESCRIPTION:${getSafelyEscapedTextForVCalendar(event.description)}`);
  }

  if (!replacedEventUrl && event.eventUrl) {
    updatedIcsLines.push(`URL:${event.eventUrl.replace(/[\r\n]/g, encodeURIComponent)}`);
  }

  if (!replacedLocation && event.location) {
    updatedIcsLines.push(`LOCATION:${getSafelyEscapedTextForVCalendar(event.location)}`);
  }

  return [...lines.slice(0, start + 1), ...updatedIcsLines, ...lines.slice(end)].join('\n');
}

export function parseIcsDate(date: string): Date {
  const [dateInfo, hourInfo = '000000'] = date.split('T');

  const year = dateInfo.substring(0, 4);
  const month = dateInfo.substring(4, 6);
  const day = dateInfo.substring(6, 8);

  const hours = hourInfo.substring(0, 2);
  const minutes = hourInfo.substring(2, 4);
  const seconds = hourInfo.substring(4, 6);

  return new Date(`${year}-${month}-${day}T${hours}:${minutes}:${seconds}.000Z`);
}

type VCalendarVersion = '1.0' | '2.0';

export function parseVCalendar(text: string): CalendarEvent[] {
  const lines = unfoldCalendarLines(text);
  const components: string[] = [];
  let duration: number | undefined;

  const partialCalendarEvents: Partial<CalendarEvent>[] = [];

  let partialCalendarEvent: Partial<CalendarEvent> = {};
  let partialCalendarReminder: Partial<CalendarEventReminder> = {};
  let vCalendarVersion: VCalendarVersion = '2.0';

  // Loop through every line
  for (const line of lines) {
    if (line.startsWith('BEGIN:')) components.push(line.slice(6));
    if (line.startsWith('END:')) components.pop();

    // Start new calendar
    if (line.startsWith('BEGIN:VCALENDAR')) {
      vCalendarVersion = '2.0';
      continue;
    }

    // Start new event
    if (line.startsWith('BEGIN:VEVENT')) {
      duration = undefined;
      partialCalendarEvent = {};
      continue;
    }

    // Finish event
    if (line.startsWith('END:VEVENT')) {
      if (partialCalendarEvent.recurrenceId && partialCalendarEvent.uid) {
        partialCalendarEvent.recurrenceMasterUid = partialCalendarEvent.uid;
        partialCalendarEvent.uid += `:${partialCalendarEvent.recurrenceId}`;
      }
      if (partialCalendarEvent.startDate && !partialCalendarEvent.endDate) {
        const length = duration ?? (partialCalendarEvent.isAllDay ? 86_400_000 : 0);
        partialCalendarEvent.endDate = new Date(partialCalendarEvent.startDate.getTime() + length);
      }
      partialCalendarEvents.push(partialCalendarEvent);
      partialCalendarEvent = {};
      continue;
    }

    // Start new reminder
    if (line.startsWith('BEGIN:VALARM')) {
      partialCalendarReminder = {};
      continue;
    }

    // Finish reminder
    if (line.startsWith('END:VALARM')) {
      partialCalendarEvent.reminders = [
        ...(partialCalendarEvent?.reminders || []),
        partialCalendarReminder as CalendarEventReminder,
      ];

      partialCalendarReminder = {};
      continue;
    }

    // Select proper vCalendar version
    if (line.startsWith('VERSION:')) {
      if (line.startsWith('VERSION:1.0')) {
        vCalendarVersion = '1.0';
      } else if (line.startsWith('VERSION:2.0')) {
        vCalendarVersion = '2.0';
      } else {
        // Default to 2.0, log warning
        vCalendarVersion = '2.0';
        console.warn(`Invalid vCalendar version found: "${line}". Defaulting to 2.0 parser.`);
      }

      continue;
    }

    if (vCalendarVersion !== '1.0' && vCalendarVersion !== '2.0') {
      console.warn(`Invalid vCalendar version found: "${vCalendarVersion}". Defaulting to 2.0 parser.`);
      vCalendarVersion = '2.0';
    }

    const component = components.at(-1);
    if (component !== 'VEVENT' && component !== 'VALARM') continue;
    if (component === 'VEVENT' && /^RDATE[:;]/i.test(line)) {
      partialCalendarEvent.isRecurring = true;
      continue;
    }
    if (component === 'VEVENT' && line.startsWith('DURATION:')) {
      duration = durationMilliseconds(line.slice('DURATION:'.length));
      continue;
    }

    const uidProperty = /^UID(?:;(?:[^":]|"[^"]*")*)?:(.*)$/i.exec(line);
    if (uidProperty) {
      const uid = getSafelyUnescapedTextFromVCalendar(uidProperty[1]);

      if (!uid) {
        continue;
      }

      if (component === 'VALARM') {
        partialCalendarReminder.uid = uid;

        continue;
      }

      partialCalendarEvent.uid = uid;

      continue;
    }

    if (line.startsWith('RECURRENCE-ID:') || line.startsWith('RECURRENCE-ID;')) {
      const recurrenceId = line.substring(line.indexOf(':') + 1).trim();

      if (!recurrenceId) {
        continue;
      }

      partialCalendarEvent.isRecurring = true;
      partialCalendarEvent.recurrenceId = recurrenceId;

      continue;
    }

    if (line.startsWith('DESCRIPTION:')) {
      const description = getSafelyUnescapedTextFromVCalendar(line.replace('DESCRIPTION:', '').trim());

      if (!description) {
        continue;
      }

      if (component === 'VALARM') {
        partialCalendarReminder.description = description;

        continue;
      }

      partialCalendarEvent.description = description;

      continue;
    }

    if (line.startsWith('SUMMARY:')) {
      const title = getSafelyUnescapedTextFromVCalendar(line.slice('SUMMARY:'.length).trim());

      if (!title) {
        continue;
      }

      partialCalendarEvent.title = title;

      continue;
    }

    if (line.startsWith('URL:')) {
      // Older versions wrote URI commas using iCalendar TEXT escaping.
      const eventUrl = line.slice('URL:'.length).trim().replaceAll('\\,', ',');

      if (!eventUrl) {
        continue;
      }

      partialCalendarEvent.eventUrl = eventUrl;

      continue;
    }

    if (line.startsWith('LOCATION:')) {
      const location = getSafelyUnescapedTextFromVCalendar((line.split('LOCATION:')[1] || '').trim());

      if (!location) {
        continue;
      }

      partialCalendarEvent.location = location;

      continue;
    }

    if (line.startsWith('DTSTART:') || line.startsWith('DTSTART;')) {
      const startDateInfo = line.slice(line.lastIndexOf(':') + 1);
      const startDate = parseIcsDate(startDateInfo);

      if (/^\d{8}$/.test(startDateInfo)) partialCalendarEvent.isAllDay = true;
      partialCalendarEvent.startDate = startDate;

      continue;
    }

    if (line.startsWith('DTEND:') || line.startsWith('DTEND;')) {
      const endDateInfo = line.slice(line.lastIndexOf(':') + 1);
      const endDate = parseIcsDate(endDateInfo);

      partialCalendarEvent.endDate = endDate;

      continue;
    }

    if (line.startsWith('ORGANIZER;')) {
      const organizerInfo = line.split(':');
      const organizerEmail = organizerInfo.slice(-1)[0] || '';

      if (!organizerEmail) {
        continue;
      }

      partialCalendarEvent.organizerEmail = organizerEmail;
    }

    if (line.startsWith('TRANSP:')) {
      const transparency = (line.split('TRANSP:')[1] || 'opaque')
        .toLowerCase() as CalendarEvent['transparency'];

      partialCalendarEvent.transparency = transparency;

      continue;
    }

    if (line.startsWith('STATUS:')) {
      const status = line.replace('STATUS:', '').trim().toUpperCase();
      partialCalendarEvent.status = (Object.keys(VCALENDAR_EVENT_STATUSES) as NonNullable<CalendarEvent['status']>[])
        .find((eventStatus) =>
          VCALENDAR_EVENT_STATUSES[eventStatus] === status || eventStatus.toUpperCase() === status
        );

      continue;
    }

    if (line.startsWith('ATTENDEE;')) {
      const attendeeInfo = line.split(':');
      const attendeeEmail = attendeeInfo.slice(-1)[0] || '';
      const attendeeStatusInfo = line.split('PARTSTAT=')[1] || '';
      const attendeeStatus = getAttendeeStatusFromVCalendar(
        (attendeeStatusInfo.split(';')[0] || 'NEEDS-ACTION') as 'ACCEPTED' | 'REJECTED' | 'NEEDS-ACTION',
      );
      const attendeeNameInfo = line.split('CN=')[1] || '';
      const attendeeName = getSafelyUnescapedTextFromVCalendar((attendeeNameInfo.split(';')[0] || '').trim());

      if (!attendeeEmail) {
        continue;
      }

      const attendee: CalendarEventAttendee = {
        email: attendeeEmail,
        status: attendeeStatus,
      };

      if (attendeeName) {
        attendee.name = attendeeName;
      }

      partialCalendarEvent.attendees = [...(partialCalendarEvent?.attendees || []), attendee];
    }

    if (line.startsWith('ACTION:')) {
      const reminderType =
        (line.replace('ACTION:', '').trim().toLowerCase() || 'display') as CalendarEventReminder['type'];

      partialCalendarReminder.type = reminderType;

      continue;
    }

    if (line.startsWith('TRIGGER:') || line.startsWith('TRIGGER;')) {
      const triggerInfo = line.split(':')[1] || '';
      let triggerDate = new Date(partialCalendarEvent.startDate || new Date());

      if (line.includes('DATE-TIME')) {
        triggerDate = parseIcsDate(triggerInfo);
      } else {
        const triggerHoursMatch = triggerInfo.match(/(\d+(?:H))/);
        const triggerMinutesMatch = triggerInfo.match(/(\d+(?:M))/);
        const triggerSecondsMatch = triggerInfo.match(/(\d+(?:S))/);

        const isNegative = triggerInfo.startsWith('-');

        if (triggerHoursMatch && triggerHoursMatch.length > 0) {
          const triggerHours = parseInt(triggerHoursMatch[0], 10);

          if (isNegative) {
            triggerDate.setUTCHours(triggerDate.getUTCHours() - triggerHours);
          } else {
            triggerDate.setUTCHours(triggerHours);
          }
        }

        if (triggerMinutesMatch && triggerMinutesMatch.length > 0) {
          const triggerMinutes = parseInt(triggerMinutesMatch[0], 10);

          if (isNegative) {
            triggerDate.setUTCMinutes(triggerDate.getUTCMinutes() - triggerMinutes);
          } else {
            triggerDate.setUTCMinutes(triggerMinutes);
          }
        }

        if (triggerSecondsMatch && triggerSecondsMatch.length > 0) {
          const triggerSeconds = parseInt(triggerSecondsMatch[0], 10);

          if (isNegative) {
            triggerDate.setUTCSeconds(triggerDate.getUTCSeconds() - triggerSeconds);
          } else {
            triggerDate.setUTCSeconds(triggerSeconds);
          }
        }
      }

      partialCalendarReminder.startDate = triggerDate.toISOString();

      continue;
    }

    if (line.startsWith('RRULE:')) {
      const rRule = line.replace('RRULE:', '').trim();

      if (!rRule) {
        continue;
      }

      partialCalendarEvent.isRecurring = true;
      partialCalendarEvent.recurringRrule = rRule;
      partialCalendarEvent.sequence = partialCalendarEvent.sequence || 0;

      continue;
    }

    if (line.startsWith('SEQUENCE:')) {
      const sequence = line.replace('SEQUENCE:', '').trim();

      if (!sequence || sequence === '0') {
        continue;
      }

      partialCalendarEvent.sequence = parseInt(sequence, 10);

      continue;
    }
  }

  return partialCalendarEvents as CalendarEvent[];
}

// NOTE: Considers weeks starting Monday, not Sunday
export function getWeeksForMonth(date: Date): { date: Date; isSameMonth: boolean }[][] {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();

  const firstOfMonth = new Date(Date.UTC(year, month, 1));
  const lastOfMonth = new Date(Date.UTC(year, month + 1, 0));

  const daysToShow = firstOfMonth.getUTCDay() + (firstOfMonth.getUTCDay() === 0 ? 6 : -1) + lastOfMonth.getUTCDate();

  const weekCount = Math.ceil(daysToShow / 7);

  const weeks: { date: Date; isSameMonth: boolean }[][] = [];

  const startingDate = new Date(firstOfMonth);
  startingDate.setUTCDate(
    startingDate.getUTCDate() - Math.abs(firstOfMonth.getUTCDay() === 0 ? 6 : (firstOfMonth.getUTCDay() - 1)),
  );

  for (let weekIndex = 0; weeks.length < weekCount; ++weekIndex) {
    for (let dayIndex = 0; dayIndex < 7; ++dayIndex) {
      if (!Array.isArray(weeks[weekIndex])) {
        weeks[weekIndex] = [];
      }

      const weekDayDate = new Date(startingDate);
      weekDayDate.setUTCDate(weekDayDate.getUTCDate() + (dayIndex + weekIndex * 7));

      const isSameMonth = weekDayDate.getUTCMonth() === month;

      weeks[weekIndex].push({ date: weekDayDate, isSameMonth });
    }
  }

  return weeks;
}

// NOTE: Considers week starting Monday, not Sunday
export function getDaysForWeek(
  date: Date,
): { date: Date; isSameDay: boolean; hours: { date: Date; isCurrentHour: boolean }[] }[] {
  const shortIsoDate = new Date().toISOString().substring(0, 10);
  const currentHour = new Date().getUTCHours();

  const days: { date: Date; isSameDay: boolean; hours: { date: Date; isCurrentHour: boolean }[] }[] = [];

  const startingDate = new Date(date);
  startingDate.setUTCDate(
    startingDate.getUTCDate() - Math.abs(startingDate.getUTCDay() === 0 ? 6 : (startingDate.getUTCDay() - 1)),
  );

  for (let dayIndex = 0; days.length < 7; ++dayIndex) {
    const dayDate = new Date(startingDate);
    dayDate.setUTCDate(dayDate.getUTCDate() + dayIndex);

    const isSameDay = dayDate.toISOString().substring(0, 10) === shortIsoDate;

    days[dayIndex] = {
      date: dayDate,
      isSameDay,
      hours: [],
    };

    for (let hourIndex = 0; hourIndex < 24; ++hourIndex) {
      const dayHourDate = new Date(dayDate);
      dayHourDate.setUTCHours(hourIndex);

      const isCurrentHour = isSameDay && hourIndex === currentHour;

      days[dayIndex].hours.push({ date: dayHourDate, isCurrentHour });
    }
  }

  return days;
}

// Calendar cells use inclusive bounds. A zero-duration event belongs to the cell containing its start.
export function calendarDisplayEnd(event: CalendarEvent): Date {
  return new Date(Math.max(new Date(event.startDate).getTime(), new Date(event.endDate).getTime() - 1));
}

export function getCalendarEventStyle(
  calendarEvent: CalendarEvent,
  calendars: Calendar[],
): { backgroundColor?: string; border?: string } {
  const matchingCalendar = calendars.find((calendar) => calendar.uid === calendarEvent.calendarId);
  const hexColor = matchingCalendar?.calendarColor || getColorAsHex('bg-gray-700');

  return calendarEvent.transparency === 'opaque'
    ? {
      backgroundColor: hexColor,
    }
    : {
      border: `1px solid ${hexColor}`,
    };
}

type RRuleFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';
type RRuleWeekDay = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';
type RRuleType = 'FREQ' | 'BYDAY' | 'BYMONTHDAY' | 'BYHOUR' | 'BYMINUTE' | 'COUNT' | 'INTERVAL' | 'UNTIL';

const rRuleToFrequencyOrWeekDay = new Map<RRuleFrequency | RRuleWeekDay, string>([
  ['DAILY', 'day'],
  ['WEEKLY', 'week'],
  ['MONTHLY', 'month'],
  ['MO', 'Monday'],
  ['TU', 'Tuesday'],
  ['WE', 'Wednesday'],
  ['TH', 'Thursday'],
  ['FR', 'Friday'],
  ['SA', 'Saturday'],
  ['SU', 'Sunday'],
]);

function convertRRuleDaysToWords(day: string | RRuleFrequency | RRuleWeekDay): string {
  if (day.includes(',')) {
    const days = day.split(',') as (typeof day)[];
    return days.map((individualDay) => rRuleToFrequencyOrWeekDay.get(individualDay as RRuleFrequency | RRuleWeekDay))
      .join(', ');
  }

  return rRuleToFrequencyOrWeekDay.get(day as RRuleFrequency | RRuleWeekDay)!;
}

function getOrdinalSuffix(number: number) {
  const text = ['th', 'st', 'nd', 'rd'] as const;
  const value = number % 100;
  return `${number}${(text[(value - 20) % 10] || text[value] || text[0])}`;
}

export function convertRRuleToWords(
  rRule: string,
  { capitalizeSentence = true }: { capitalizeSentence?: boolean } = {},
): string {
  const rulePart = rRule.replace('RRULE:', '');

  const rulePieces = rulePart.split(';');

  const parsedRRule: Partial<Record<RRuleType, string>> = {};

  rulePieces.forEach(function (rulePiece) {
    const keyAndValue = rulePiece.split('=') as [RRuleType, string];
    const [key, value] = keyAndValue;

    parsedRRule[key] = value;
  });

  const frequency = parsedRRule.FREQ;
  const byDay = parsedRRule.BYDAY;
  const byMonthDay = parsedRRule.BYMONTHDAY;
  const byHour = parsedRRule.BYHOUR;
  const byMinute = parsedRRule.BYMINUTE;
  const count = parsedRRule.COUNT;
  const interval = parsedRRule.INTERVAL;
  const until = parsedRRule.UNTIL;

  const words: string[] = [];

  if (frequency === 'DAILY') {
    if (byHour) {
      if (byMinute) {
        words.push(`${capitalizeSentence ? 'Every' : 'every'} day at ${byHour}:${byMinute}`);
      } else {
        words.push(`${capitalizeSentence ? 'Every' : 'every'} day at ${byHour}:00`);
      }
    } else {
      words.push(`${capitalizeSentence ? 'Every' : 'every'} day`);
    }

    if (count) {
      if (count === '1') {
        words.push(`for 1 time`);
      } else {
        words.push(`for ${count} times`);
      }
    }

    if (until) {
      const untilDate = parseIcsDate(until);

      words.push(`until ${untilDate.toISOString().substring(0, 10)}`);
    }

    return words.join(' ');
  }

  if (frequency === 'WEEKLY') {
    if (byDay) {
      if (interval && parseInt(interval, 10) > 1) {
        words.push(
          `${capitalizeSentence ? 'Every' : 'every'} ${interval} ${rRuleToFrequencyOrWeekDay.get(frequency)}s on ${
            convertRRuleDaysToWords(byDay)
          }`,
        );
      } else {
        words.push(
          `${capitalizeSentence ? 'Every' : 'every'} ${rRuleToFrequencyOrWeekDay.get(frequency)} on ${
            convertRRuleDaysToWords(byDay)
          }`,
        );
      }
    }

    if (byMonthDay) {
      words.push(`the ${getOrdinalSuffix(parseInt(byMonthDay, 10))}`);
    }

    if (count) {
      if (count === '1') {
        words.push(`for 1 time`);
      } else {
        words.push(`for ${count} times`);
      }
    }

    if (until) {
      const untilDate = parseIcsDate(until);

      words.push(`until ${untilDate.toISOString().substring(0, 10)}`);
    }

    return words.join(' ');
  }

  // monthly
  if (frequency === 'MONTHLY' && byMonthDay) {
    if (interval && parseInt(interval, 10) > 1) {
      words.push(
        `${capitalizeSentence ? 'Every' : 'every'} ${interval} ${rRuleToFrequencyOrWeekDay.get(frequency)}s on the ${
          getOrdinalSuffix(parseInt(byMonthDay, 10))
        }`,
      );
    } else {
      words.push(
        `${capitalizeSentence ? 'Every' : 'every'} ${rRuleToFrequencyOrWeekDay.get(frequency)} on the ${
          getOrdinalSuffix(parseInt(byMonthDay, 10))
        }`,
      );
    }

    if (count) {
      if (count === '1') {
        words.push(` for 1 time`);
      } else {
        words.push(` for ${count} times`);
      }
    }

    if (until) {
      const untilDate = parseIcsDate(until);

      words.push(`until ${untilDate.toISOString().substring(0, 10)}`);
    }

    return words.join(' ');
  }

  return words.join(' ');
}

type ParsedTimeZone = {
  id: string;
  label: string;
  utcOffset: number;
};

function offsetStringToNumeric(offsetString: string): number {
  const sign = offsetString.startsWith('GMT-') ? -1 : 1;
  const [hours, minutes] = offsetString.slice(4).split(':').map(Number);
  return sign * (hours * 60 + minutes) || 0;
}

export function getTimeZones(): ParsedTimeZone[] {
  const supportedTimeZones = Intl.supportedValuesOf('timeZone');

  const timezones: ParsedTimeZone[] = [{
    id: 'UTC',
    label: 'UTC',
    utcOffset: 0,
  }];

  const now = new Date();

  for (const tz of supportedTimeZones) {
    // Some browsers return UTC as a timezone, so we can skip it to avoid duplicates
    if (timezones.find((timezone) => timezone.id === tz)) {
      continue;
    }

    const offsetFormat = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      timeZoneName: 'longOffset',
    });

    const formattedOffset = offsetFormat.format(now);
    const [, offsetString] = formattedOffset.split(', ');

    const offsetNumeric = offsetStringToNumeric(offsetString);

    timezones.push({
      id: tz,
      label: `${tz} (${offsetString})`,
      utcOffset: offsetNumeric,
    });
  }

  return timezones;
}
