import page, { RequestHandlerParams } from '/lib/page.ts';

import { Calendar, CalendarEvent, CalendarEventModel, CalendarModel } from '/lib/models/calendar.ts';
import { convertFormDataToObject, html, serializeForInlineScript } from '/public/ts/utils/misc.ts';
import { parseCalendarInputDate, updateIcs } from '/public/ts/utils/calendar.ts';
import { getFormDataField } from '/public/ts/utils/form.ts';
import { formFields } from '/components/calendar/ViewCalendarEvent.tsx';
import { AppConfig } from '/lib/config.ts';
import { basicLayoutResponse } from '/lib/utils/layout.tsx';
import Loading from '/components/Loading.ts';

async function getSelectedEvent(userId: string, calendarId: string, match: URLPatternResult) {
  const encoded = match.pathname.groups.calendarEventId;
  if (!encoded) throw new Error('NotFound');
  let uid: string;
  try {
    uid = decodeURIComponent(encoded);
  } catch {
    throw new Error('NotFound');
  }
  const exact = await CalendarEventModel.get(userId, calendarId, uid);
  if (exact) return exact;

  // Older editor links appended the occurrence date with an unescaped colon.
  const legacyMaster = encoded.replace(/:\d{8}(?:T\d{6}Z?)?$/, '');
  if (legacyMaster !== encoded) {
    const master = await CalendarEventModel.get(userId, calendarId, decodeURIComponent(legacyMaster));
    if (master?.isRecurring) return master;
  }
}

async function get({ request, user, match, session, isRunningLocally }: RequestHandlerParams) {
  const calendarConfig = await AppConfig.getCalendarConfig();

  if (!calendarConfig.enableCalDavServer) {
    throw new Error('CalDAV server is not enabled');
  }

  if (!(await AppConfig.isAppEnabled('calendar'))) {
    throw new Error('Calendar app is not enabled');
  }

  const searchParams = new URL(request.url).searchParams;
  const calendarId = searchParams.get('calendarId') || undefined;

  if (!calendarId) {
    return new Response('Bad request', { status: 400 });
  }

  const calendarEvent = await getSelectedEvent(user!.id, calendarId, match);

  if (!calendarEvent) {
    throw new Error('NotFound');
  }

  const calendars = await CalendarModel.list(user!.id);

  const htmlContent = defaultHtmlContent({ calendarEvent, calendars, formData: {} });

  return basicLayoutResponse(htmlContent, {
    currentPath: match.pathname.input,
    titlePrefix: `${calendarEvent.title} - Calendar Event`,
    match,
    request,
    user,
    session,
    isRunningLocally,
  });
}

async function post({ request, user, match, session, isRunningLocally }: RequestHandlerParams) {
  const calendarConfig = await AppConfig.getCalendarConfig();

  if (!calendarConfig.enableCalDavServer) {
    throw new Error('CalDAV server is not enabled');
  }

  if (!(await AppConfig.isAppEnabled('calendar'))) {
    throw new Error('Calendar app is not enabled');
  }

  const searchParams = new URL(request.url).searchParams;
  const calendarId = searchParams.get('calendarId') || undefined;

  if (!calendarId) {
    return new Response('Bad request', { status: 400 });
  }

  const calendarEvent = await getSelectedEvent(user!.id, calendarId, match);

  if (!calendarEvent) {
    throw new Error('NotFound');
  }

  const calendars = await CalendarModel.list(user!.id);

  const formData = await request.formData();
  let errorMessage: string | undefined = undefined;
  let notice: string | undefined = undefined;

  const updateType = getFormDataField(formData, 'update-type') as 'raw' | 'ui';

  calendarEvent.title = getFormDataField(formData, 'title');
  for (const field of ['startDate', 'endDate'] as const) {
    const submitted = getFormDataField(formData, field);
    // The form shows minutes. Preserve stored seconds when that field was left alone.
    if (submitted !== calendarEvent[field]?.toISOString().slice(0, 16)) {
      calendarEvent[field] = parseCalendarInputDate(submitted);
    }
  }
  calendarEvent.isAllDay = getFormDataField(formData, 'isAllDay') === 'true';
  calendarEvent.status = getFormDataField(formData, 'status') as CalendarEvent['status'];

  calendarEvent.description = getFormDataField(formData, 'description') || undefined;
  calendarEvent.eventUrl = getFormDataField(formData, 'eventUrl') || undefined;
  calendarEvent.location = getFormDataField(formData, 'location') || undefined;
  calendarEvent.transparency = getFormDataField(formData, 'transparency') as CalendarEvent['transparency'] ||
    'opaque';
  const rawIcs = getFormDataField(formData, 'ics');

  try {
    if (!calendarEvent.title && updateType === 'ui') {
      throw new Error(`Title is required.`);
    }

    formFields(calendarEvent, calendars, updateType).forEach((field) => {
      if (field.required) {
        const value = formData.get(field.name);

        if (!value) {
          throw new Error(`${field.label} is required`);
        }
      }
    });

    let updatedIcs = '';

    if (updateType === 'raw') {
      updatedIcs = rawIcs;
    } else if (updateType === 'ui') {
      if (!calendarEvent.title || !calendarEvent.startDate || !calendarEvent.endDate) {
        throw new Error(`Title, start date, and end date are required.`);
      }

      updatedIcs = updateIcs(calendarEvent.data || '', calendarEvent);
    }

    await CalendarEventModel.update(user!.id, calendarEvent.url, updatedIcs, calendarEvent.etag);

    notice = 'Event updated successfully!';
  } catch (error) {
    console.error(error);

    errorMessage = (error as Error).toString();
  }

  const updatedCalendarEvent = await CalendarEventModel.get(user!.id, calendarId, calendarEvent.uid!);
  if (!updatedCalendarEvent) throw new Error('NotFound');

  const htmlContent = defaultHtmlContent({
    calendarEvent: updatedCalendarEvent,
    calendars,
    notice,
    error: errorMessage,
    formData: convertFormDataToObject(formData),
  });

  return basicLayoutResponse(htmlContent, {
    currentPath: match.pathname.input,
    titlePrefix: `${calendarEvent.title} - Calendar Event`,
    match,
    request,
    user,
    session,
    isRunningLocally,
  });
}

function defaultHtmlContent({ calendarEvent, calendars, error, notice, formData }: {
  calendarEvent: CalendarEvent;
  calendars: Calendar[];
  error?: string;
  notice?: string;
  formData: Record<string, any>;
}) {
  const htmlContent = html`
    <main id="main">
      <section id="view-calendar-event">
        ${Loading()}
      </section>
    </main>

    <script type="module">
    import { h, render, Fragment } from 'preact';

    // Imported files need some preact globals to work
    window.h = h;
    window.Fragment = Fragment;

    import ViewCalendarEvent from '/public/components/calendar/ViewCalendarEvent.js';

    const viewCalendarEventElement = document.getElementById('view-calendar-event');

    if (viewCalendarEventElement) {
      const viewCalendarEventApp = h(ViewCalendarEvent, {
        initialCalendarEvent: ${serializeForInlineScript(calendarEvent)},
        calendars: ${serializeForInlineScript(calendars)},
        formData: ${serializeForInlineScript(formData)},
        error: ${serializeForInlineScript(error)},
        notice: ${serializeForInlineScript(notice)},
      });

      render(viewCalendarEventApp, viewCalendarEventElement);

      document.getElementById('loading')?.remove();
    }
    </script>
  `;

  return htmlContent;
}

export default page({
  get,
  post,
  accessMode: 'user',
});
