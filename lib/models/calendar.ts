import { DAVCalendar, DAVModel, DAVObject } from '/lib/models/dav.ts';
import { AppConfig } from '/lib/config.ts';
import { getColorAsHex, parseVCalendar } from '/public/ts/utils/calendar.ts';
import { concurrentPromises } from '/public/ts/utils/misc.ts';
import { UserModel } from '/lib/models/user.ts';

export interface Calendar extends DAVCalendar {
  isVisible: boolean;
}

export interface CalendarEvent extends DAVObject {
  calendarId: string;
  startDate: Date;
  endDate: Date;
  title: string;
  isAllDay: boolean;
  organizerEmail: string;
  attendees?: CalendarEventAttendee[];
  reminders?: CalendarEventReminder[];
  transparency: 'opaque' | 'transparent';
  description?: string;
  location?: string;
  eventUrl?: string;
  sequence?: number;
  status?: 'scheduled' | 'pending' | 'canceled';
  isRecurring?: boolean;
  recurringRrule?: string;
  recurrenceId?: string;
  recurrenceMasterUid?: string;
}

export interface CalendarEventAttendee {
  email: string;
  status: 'accepted' | 'rejected' | 'invited';
  name?: string;
}

export interface CalendarEventReminder {
  uid?: string;
  startDate: string;
  type: 'email' | 'sound' | 'display';
  acknowledgedAt?: string;
  description?: string;
}

const calendarConfig = await AppConfig.getCalendarConfig();

export class CalendarModel {
  static async list(
    userId: string,
  ): Promise<Calendar[]> {
    const client = new DAVModel(calendarConfig.calDavUrl, userId);

    const davCalendars = await client.fetchCalendars();

    const user = await UserModel.getById(userId);

    const calendars: Calendar[] = davCalendars.map((davCalendar) => {
      const uid = davCalendar.url.split('/').filter(Boolean).pop()!;

      return {
        ...davCalendar,
        displayName: davCalendar.displayName || '(empty)',
        calendarColor: davCalendar.calendarColor || getColorAsHex('bg-gray-700'),
        isVisible: !user.extra.hidden_calendar_ids?.includes(uid),
        uid,
      };
    });

    return calendars;
  }

  static async get(
    userId: string,
    calendarId: string,
  ): Promise<Calendar | undefined> {
    const calendars = await this.list(userId);

    return calendars.find((calendar) => calendar.uid === calendarId);
  }

  static async create(
    userId: string,
    name: string,
    color: string,
  ): Promise<void> {
    const calendarId = crypto.randomUUID();
    const client = new DAVModel(calendarConfig.calDavUrl, userId);
    const calendarUrl = client.collectionUrl(calendarId);

    await client.createCalendar(calendarUrl, name, color);
  }

  static async update(
    userId: string,
    calendarUrl: string,
    displayName: string,
    color?: string,
  ): Promise<void> {
    const client = new DAVModel(calendarConfig.calDavUrl, userId);

    await client.updateCalendar(calendarUrl, displayName, color);
  }

  static async delete(
    userId: string,
    calendarId: string,
  ): Promise<void> {
    const client = new DAVModel(calendarConfig.calDavUrl, userId);
    const calendarUrl = client.collectionUrl(calendarId);

    await client.deleteObject(calendarUrl);
  }
}

interface CalendarEventListOptions {
  dateRange?: { start: Date; end: Date };
  includeData?: boolean;
}

export class CalendarEventModel {
  private static async fetchByCalendarId(
    userId: string,
    calendarId: string,
    { dateRange, includeData }: CalendarEventListOptions,
  ): Promise<CalendarEvent[]> {
    const client = new DAVModel(calendarConfig.calDavUrl, userId);

    const calendarUrl = client.collectionUrl(calendarId);
    const originals = await client.fetchCalendarObjects(calendarUrl, { timeRange: dateRange });
    const resources = new Map(originals.map((resource) => [
      resource.url,
      { resource, events: parseVCalendar(resource.data || '') },
    ]));
    if (dateRange && Array.from(resources.values()).some(({ events }) => events.some((event) => event.isRecurring))) {
      const expanded = await client.fetchCalendarObjects(calendarUrl, { timeRange: dateRange, expand: true });
      for (const resource of expanded) {
        const original = resources.get(resource.url);
        const events = parseVCalendar(resource.data || '');
        if (!events.some((event) => event.recurrenceId)) continue;
        const rule = original?.events.find((event) => event.recurringRrule)?.recurringRrule;
        for (const event of events) event.recurringRrule = rule;
        resources.set(resource.url, { resource: original?.resource ?? resource, events });
      }
    }

    return Array.from(resources.values()).flatMap(({ resource, events }) =>
      events.map((event) => ({
        ...event,
        url: resource.url,
        etag: resource.etag,
        uid: event.uid || resource.url.split('/').pop(),
        calendarId,
        ...(includeData ? { data: resource.data } : {}),
      }))
    );
  }

  static async list(
    userId: string,
    calendarIds: string[],
    options: CalendarEventListOptions = {},
  ): Promise<CalendarEvent[]> {
    const allCalendarEvents: CalendarEvent[] = [];

    await concurrentPromises(
      calendarIds.map((calendarId) => async () => {
        const calendarEvents = await this.fetchByCalendarId(userId, calendarId, options);

        allCalendarEvents.push(...calendarEvents);

        return calendarEvents;
      }),
      5,
    );

    return allCalendarEvents;
  }

  static async get(
    userId: string,
    calendarId: string,
    eventId: string,
  ): Promise<CalendarEvent | undefined> {
    const client = new DAVModel(calendarConfig.calDavUrl, userId);

    const calendarUrl = client.collectionUrl(calendarId);
    const resources = await client.fetchCalendarObjects(calendarUrl, { uid: eventId });
    for (const resource of resources) {
      // CalDAV text-match can return substring matches. Only mutate the resource with the exact master UID.
      if (new URL('.', resource.url).href !== new URL(calendarUrl).href) continue;
      const events = parseVCalendar(resource.data || '');
      const event = events.find((item) => !item.recurrenceId && item.uid === eventId) ??
        events.find((item) => item.recurrenceMasterUid === eventId);
      if (event) {
        return { ...resource, ...event, uid: eventId, calendarId };
      }
    }
    return undefined;
  }

  static async create(
    userId: string,
    calendarId: string,
    eventId: string,
    vCalendar: string,
  ): Promise<void> {
    const client = new DAVModel(calendarConfig.calDavUrl, userId);

    const calendarUrl = client.collectionUrl(calendarId);

    const url = `${calendarUrl}${encodeURIComponent(eventId)}.ics`;
    await client.createObject(url, vCalendar, 'calendar');
  }

  static async update(
    userId: string,
    eventUrl: string,
    ics: string,
    etag?: string,
  ): Promise<void> {
    const client = new DAVModel(calendarConfig.calDavUrl, userId);

    await client.updateObject(eventUrl, ics, 'calendar', etag);
  }

  static async delete(
    userId: string,
    eventUrl: string,
    etag?: string,
  ): Promise<void> {
    const client = new DAVModel(calendarConfig.calDavUrl, userId);

    await client.deleteObject(eventUrl, etag);
  }
}
