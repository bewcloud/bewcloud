import page, { RequestHandlerParams } from '/lib/page.ts';

import { CalendarEvent, CalendarEventModel, CalendarModel } from '/lib/models/calendar.ts';
import { generateVCalendar, getDateRangeForCalendarView } from '/public/ts/utils/calendar.ts';
import { AppConfig } from '/lib/config.ts';

export interface RequestBody {
  calendarIds: string[];
  calendarView: 'day' | 'week' | 'month';
  calendarStartDate: string;
  calendarId: string;
  title: string;
  startDate: string;
  endDate: string;
  isAllDay?: boolean;
}

export interface ResponseBody {
  success: boolean;
  newCalendarEvents: CalendarEvent[];
}

async function post({ request, user }: RequestHandlerParams) {
  if (!(await AppConfig.isAppEnabled('calendar'))) {
    return new Response('Forbidden', { status: 403 });
  }

  const requestBody = await request.clone().json() as RequestBody;

  if (
    !requestBody.calendarId || !requestBody.calendarIds || !requestBody.title || !requestBody.startDate ||
    !requestBody.endDate || !requestBody.calendarView || !requestBody.calendarStartDate
  ) {
    return new Response('Bad Request', { status: 400 });
  }

  const calendar = await CalendarModel.get(user!.id, requestBody.calendarId);

  if (!calendar) {
    return new Response('Not Found', { status: 404 });
  }

  const userId = user!.id;

  const eventId = crypto.randomUUID();

  const newEvent: CalendarEvent = {
    calendarId: requestBody.calendarId,
    title: requestBody.title,
    startDate: new Date(requestBody.startDate),
    endDate: new Date(requestBody.endDate),
    isAllDay: Boolean(requestBody.isAllDay),
    organizerEmail: user!.email,
    transparency: 'opaque',
    url: `${calendar.url}/${eventId}.ics`,
    uid: eventId,
  };

  if (
    newEvent.isAllDay && newEvent.startDate.toISOString().slice(0, 10) === newEvent.endDate.toISOString().slice(0, 10)
  ) {
    newEvent.endDate.setUTCDate(newEvent.endDate.getUTCDate() + 1);
  }

  const vCalendar = generateVCalendar([newEvent]);

  await CalendarEventModel.create(userId, requestBody.calendarId, eventId, vCalendar);

  const dateRange = getDateRangeForCalendarView(
    requestBody.calendarStartDate,
    requestBody.calendarView,
  );

  const newCalendarEvents = await CalendarEventModel.list(userId, requestBody.calendarIds, { dateRange });

  const responseBody: ResponseBody = { success: true, newCalendarEvents };

  return new Response(JSON.stringify(responseBody));
}

export default page({
  post,
  accessMode: 'user',
});
