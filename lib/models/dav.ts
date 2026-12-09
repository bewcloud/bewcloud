import xml2js from 'xml2js';

import { escapeXml } from '/public/ts/utils/misc.ts';

export interface DAVObject {
  url: string;
  data?: string;
  etag?: string;
  uid?: string;
}

export interface DAVCollection {
  url: string;
  displayName?: string;
  ctag?: string;
  uid?: string;
}

export interface DAVCalendar extends DAVCollection {
  calendarColor?: string;
}

export interface CalendarQueryOptions {
  uid?: string;
  timeRange?: { start: Date; end: Date };
  expand?: boolean;
}

interface DAVProperties {
  resourcetype?: { calendar?: string[]; addressbook?: string[] }[];
  displayname?: string[];
  getctag?: string[];
  'calendar-color'?: string[];
  getetag?: string[];
  'calendar-data'?: string[];
  'address-data'?: string[];
}

interface DAVResource {
  href: string[];
  status?: string[];
  propstat?: { prop: DAVProperties[]; status: string[] }[];
}

const namespaces = `xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"
  xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:a="http://apple.com/ns/ical/"
  xmlns:cs="http://calendarserver.org/ns/"`;

function decodeProperty(value: string | undefined): string | undefined {
  // bewCloud stores URL-encoded properties; other DAV clients may write plain text.
  try {
    return value === undefined ? undefined : decodeURIComponent(value);
  } catch {
    return value;
  }
}

export class DAVModel {
  private homeUrl: string;

  constructor(serverUrl: string, private userId: string) {
    this.homeUrl = new URL(`${serverUrl.replace(/\/+$/, '')}/${encodeURIComponent(userId)}/`).href;
  }

  collectionUrl(collectionId: string): string {
    const segment = decodeURIComponent(collectionId);
    if (
      collectionId !== collectionId.trim() || /[\t\r\n]/.test(collectionId) || !segment || segment === '.' ||
      segment === '..' || /[/\\]/.test(segment) || /[?#]/.test(collectionId)
    ) {
      throw new Error('Invalid DAV collection identifier');
    }
    return this.homeUrl + collectionId + '/';
  }

  private async request(
    url: string,
    method: string,
    body?: string,
    headers: Record<string, string> = {},
  ): Promise<{ url: string; props: DAVProperties }[]> {
    if (!new URL(url).href.startsWith(this.homeUrl)) throw new Error('Invalid DAV resource URL');
    const response = await fetch(url, {
      method,
      redirect: 'error',
      headers: {
        'X-Remote-User': this.userId,
        'Content-Type': 'application/xml; charset=utf-8',
        ...headers,
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    const responseBody = await response.text();

    if (!response.ok) {
      throw new Error(`DAV ${method} failed: ${response.status} ${response.statusText}`);
    }

    if (response.status !== 207) {
      if (['PROPFIND', 'REPORT', 'PROPPATCH'].includes(method)) {
        throw new Error(`DAV ${method} ${url} returned an invalid multistatus response`);
      }
      return [];
    }

    const document = await xml2js.parseStringPromise(responseBody, {
      tagNameProcessors: [xml2js.processors.stripPrefix],
      ignoreAttrs: true,
    });
    if (document?.multistatus === undefined) throw new Error('Invalid DAV multistatus');
    const resources: DAVResource[] = document.multistatus.response ?? [];
    const responses = [];
    const reading = method === 'PROPFIND' || method === 'REPORT';
    for (const resource of resources) {
      const href = resource.href?.[0];
      if (!href) throw new Error('Missing DAV href');
      const resourceUrl = new URL(href, url);
      if (!resourceUrl.href.startsWith(this.homeUrl)) throw new Error('Invalid DAV resource URL');

      const props: DAVProperties = {};
      for (const { status, prop } of resource.propstat ?? []) {
        if (reading && /^HTTP\/\S+ 404\b/.test(status[0])) continue;
        if (!/^HTTP\/\S+ 2\d\d\b/.test(status[0])) throw new Error(`DAV ${method} failed: ${status[0]}`);
        Object.assign(props, ...prop);
      }
      if (!resource.propstat?.length) {
        const status = resource.status?.[0] || '';
        if (reading && /^HTTP\/\S+ 404\b/.test(status)) continue;
        if (!/^HTTP\/\S+ 2\d\d\b/.test(status)) throw new Error(`DAV ${method} failed: ${status}`);
      }
      responses.push({ url: resourceUrl.href, props });
    }
    if (!reading && !responses.length) throw new Error('Empty DAV multistatus');
    return responses;
  }

  private async fetchCollections(type: 'calendar' | 'addressbook'): Promise<DAVCalendar[]> {
    const responses = await this.request(
      this.homeUrl,
      'PROPFIND',
      `<d:propfind ${namespaces}><d:prop>
        <d:displayname/><d:resourcetype/><cs:getctag/>
        ${type === 'calendar' ? '<a:calendar-color/>' : ''}
      </d:prop></d:propfind>`,
      { Depth: '1' },
    );

    return responses.filter(({ props }) => props.resourcetype?.some((resourceType) => resourceType[type])).map((
      { url, props },
    ) => ({
      url,
      displayName: decodeProperty(props.displayname?.[0]),
      ctag: props.getctag?.[0],
      ...(type === 'calendar' ? { calendarColor: decodeProperty(props['calendar-color']?.[0]) } : {}),
    }));
  }

  fetchCalendars(): Promise<DAVCalendar[]> {
    return this.fetchCollections('calendar');
  }

  fetchAddressBooks(): Promise<DAVCollection[]> {
    return this.fetchCollections('addressbook');
  }

  async fetchCalendarObjects(calendarUrl: string, options: CalendarQueryOptions = {}): Promise<DAVObject[]> {
    const { timeRange, expand, uid } = options;

    let range = '';
    if (timeRange) {
      if (!(timeRange.start < timeRange.end)) throw new Error('Invalid calendar time range');
      const start = timeRange.start.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      const end = timeRange.end.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      range = `start="${start}" end="${end}"`;
    }

    const filter = uid
      ? `<c:prop-filter name="UID"><c:text-match>${escapeXml(uid)}</c:text-match></c:prop-filter>`
      : '';
    const responses = await this.request(
      calendarUrl,
      'REPORT',
      `<c:calendar-query ${namespaces}>
        <d:prop><d:getetag/><c:calendar-data>${expand && range ? `<c:expand ${range}/>` : ''}</c:calendar-data></d:prop>
        <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">
          ${range ? `<c:time-range ${range}/>` : ''}${filter}
        </c:comp-filter></c:comp-filter></c:filter>
      </c:calendar-query>`,
      { Depth: '1' },
    );

    return responses.filter(({ props }) => props['calendar-data']?.[0] !== undefined)
      .map(({ url, props }) => ({ url, etag: props.getetag?.[0], data: props['calendar-data']?.[0] }));
  }

  async fetchVCards(addressBookUrl: string): Promise<DAVObject[]> {
    const responses = await this.request(
      addressBookUrl,
      'REPORT',
      `<card:addressbook-query ${namespaces}>
        <d:prop><d:getetag/><card:address-data/></d:prop>
        <card:filter/>
      </card:addressbook-query>`,
      { Depth: '1' },
    );

    return responses.filter(({ props }) => props['address-data']?.[0] !== undefined)
      .map(({ url, props }) => ({ url, etag: props.getetag?.[0], data: props['address-data']?.[0] }));
  }

  async createCalendar(url: string, displayName: string, color: string): Promise<void> {
    await this.request(
      url,
      'MKCALENDAR',
      `<c:mkcalendar ${namespaces}><d:set><d:prop>
        <d:displayname>${escapeXml(encodeURIComponent(displayName))}</d:displayname>
        <a:calendar-color>${escapeXml(encodeURIComponent(color))}</a:calendar-color>
      </d:prop></d:set></c:mkcalendar>`,
    );
  }

  async updateCalendar(url: string, displayName: string, color?: string): Promise<void> {
    await this.request(
      url,
      'PROPPATCH',
      `<d:propertyupdate ${namespaces}><d:set><d:prop>
        <d:displayname>${escapeXml(encodeURIComponent(displayName))}</d:displayname>
        ${color ? `<a:calendar-color>${escapeXml(encodeURIComponent(color))}</a:calendar-color>` : ''}
      </d:prop></d:set></d:propertyupdate>`,
    );
  }

  async createAddressBook(url: string, displayName: string): Promise<void> {
    await this.request(
      url,
      'MKCOL',
      `<d:mkcol ${namespaces}><d:set><d:prop>
        <d:displayname>${escapeXml(encodeURIComponent(displayName))}</d:displayname>
        <d:resourcetype><d:collection/><card:addressbook/></d:resourcetype>
      </d:prop></d:set></d:mkcol>`,
    );
  }

  async createObject(url: string, content: string, type: 'calendar' | 'vcard'): Promise<void> {
    await this.request(url, 'PUT', content, {
      'Content-Type': `text/${type}; charset=utf-8`,
      'If-None-Match': '*',
    });
  }

  async updateObject(url: string, content: string, type: 'calendar' | 'vcard', etag?: string): Promise<void> {
    await this.request(url, 'PUT', content, {
      'Content-Type': `text/${type}; charset=utf-8`,
      ...(etag ? { 'If-Match': etag } : {}),
    });
  }

  async deleteObject(url: string, etag?: string): Promise<void> {
    await this.request(url, 'DELETE', undefined, etag ? { 'If-Match': etag } : {});
  }
}
