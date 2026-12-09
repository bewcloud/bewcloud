import { DOMParser, initParser } from '@b-fuze/deno-dom/wasm-noinit';
import { assertEquals } from '@std/assert';

import { generateFieldHtml } from './form.ts';

await initParser();

Deno.test('select options preserve literal labels and values without interpreting HTML', () => {
  const label = 'QA João & <Work> "calendar" 100% %20';
  const value = 'calendar" data-injected="true & <work>';
  const formData = new FormData();
  formData.set('calendarId', value);
  const html = generateFieldHtml({
    name: 'calendarId',
    label: 'Calendar',
    type: 'select',
    options: [
      { label: 'Other calendar', value: 'other' },
      { label, value },
    ],
  }, formData);
  const document = new DOMParser().parseFromString(html, 'text/html');
  const option = document.querySelector('option[selected]')!;

  assertEquals(option.textContent.trim(), label);
  assertEquals(option.getAttribute('value'), value);
  assertEquals(option.hasAttribute('data-injected'), false);
  assertEquals(option.children.length, 0);
  assertEquals(document.querySelectorAll('option').length, 2);
});

Deno.test('that generateFieldHtml escapes select option labels and values', () => {
  const fieldHtml = generateFieldHtml({
    name: 'calendarId',
    label: 'Calendar',
    type: 'select',
    value: 'personal',
    options: [
      { label: '<img src=x onerror=alert(1)>', value: 'personal' },
      { label: 'Work', value: '"><img src=x onerror=alert(2)>' },
    ],
  }, new FormData());

  assertEquals(fieldHtml.includes('<img'), false);
  assertEquals(fieldHtml.includes('&lt;img src=x onerror=alert(1)&gt;'), true);
  assertEquals(fieldHtml.includes('value="&quot;&gt;&lt;img src=x onerror=alert(2)&gt;"'), true);
});
