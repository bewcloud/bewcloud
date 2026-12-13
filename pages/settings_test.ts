import { DOMParser } from '@b-fuze/deno-dom';
import { assert, assertEquals, assertStringIncludes } from '@std/assert';

import { getDataFromRequest, PASSWORD_SALT } from '/lib/auth.ts';
import { AppConfig } from '/lib/config.ts';
import { EmailModel } from '/lib/models/email.ts';
import { UserModel, VerificationCodeModel } from '/lib/models/user.ts';
import type { User } from '/lib/types.ts';
import { generateHash } from '/public/ts/utils/misc.ts';
import settings from './settings.ts';

Deno.test('SSO users can verify their current email in Settings to use DAV', async () => {
  const { auth } = await AppConfig.getConfig();
  const { enableEmailVerification } = auth;
  const { getByEmail, markEmailVerified, update } = UserModel;
  const { create, validate } = VerificationCodeModel;
  const { sendVerificationEmail } = EmailModel;
  const email = 'sso@example.com';
  const user: User = {
    id: 'user',
    email,
    hashed_password: '',
    subscription: { external: {}, expires_at: '', updated_at: '' },
    status: 'active',
    extra: {
      is_email_verified: false,
      dav_hashed_password: await generateHash(`dav-password:${PASSWORD_SALT}`, 'SHA-256'),
    },
    created_at: new Date(),
  };
  const authenticate = () =>
    getDataFromRequest(
      new Request('http://localhost:8000/dav', {
        headers: { authorization: `Basic ${btoa(`${email}:dav-password`)}` },
      }),
    );
  const settingsPage = async (fields?: Record<string, string>, requestUser = structuredClone(user)) => {
    const request = new Request('http://localhost:8000/settings', {
      method: fields ? 'POST' : 'GET',
      body: fields ? new URLSearchParams(fields) : undefined,
    });
    const match = new URLPattern({ pathname: '/settings' }).exec(request.url)!;
    const handler = fields ? settings.post! : settings.get!;
    const response = await handler({ request, match, user: requestUser, isRunningLocally: true });
    return new DOMParser().parseFromString(await response.text(), 'text/html')!;
  };

  try {
    auth.enableEmailVerification = true;
    UserModel.getByEmail = () => Promise.resolve(user);
    UserModel.markEmailVerified = (id, address) => {
      if (id !== user.id || address !== user.email) {
        return Promise.resolve(false);
      }
      user.extra.is_email_verified = true;
      return Promise.resolve(true);
    };
    UserModel.update = (updated) => {
      Object.assign(user, updated);
      return Promise.resolve();
    };
    VerificationCodeModel.create = () => Promise.resolve('123456');
    const recipients: string[] = [];
    EmailModel.sendVerificationEmail = (address, code) => {
      assertEquals(code, '123456');
      recipients.push(address);
      return Promise.resolve();
    };
    VerificationCodeModel.validate = (_, address, code) =>
      address === email && code === '123456' ? Promise.resolve() : Promise.reject(new Error('Invalid code'));

    const page = await settingsPage();
    const verifyForm = page.querySelector('input[value="send-verification-code"]')?.closest('form');
    assert(verifyForm);
    assertStringIncludes(verifyForm.textContent, email);
    assertEquals(verifyForm.querySelector('input[name=email]'), null);
    const changeForm = page.querySelector('input[value="change-email"]')?.closest('form');
    assert(changeForm);
    assert(changeForm.querySelector('input[name=email]'));
    assertStringIncludes(changeForm.textContent, 'Change email');
    assertStringIncludes(changeForm.textContent, 'SSO provider');

    const otherEmail = 'other@example.com';
    const sent = await settingsPage({ action: 'send-verification-code', email: otherEmail });
    const codeForm = sent.querySelector('input[value="verify-current-email"]')?.closest('form');
    assert(codeForm);
    assert(codeForm.querySelector('input[name=verification-code]'));
    assertEquals(codeForm.querySelector('input[name=email]'), null);
    assertStringIncludes(codeForm.textContent, email);
    assertEquals(recipients, [email]);
    assertEquals(await authenticate(), null);

    const verification = { action: 'verify-current-email', email: otherEmail };
    const invalid = await settingsPage({ ...verification, 'verification-code': '000000' });
    assertStringIncludes(invalid.body.textContent, 'Invalid code');
    assertEquals(await authenticate(), null);
    await settingsPage({ ...verification, 'request-new-code': '1' });
    assertEquals(recipients, [email, email]);
    const confirmation = { ...verification, 'verification-code': '123456' };
    const pendingVerification = structuredClone(user);
    user.email = otherEmail;
    const stale = await settingsPage(confirmation, pendingVerification);
    assertEquals(user.email, otherEmail);
    assertEquals(user.extra.is_email_verified, false);
    assertStringIncludes(stale.body.textContent, 'Your email address changed');

    user.email = email;
    const beforePasswordChange = structuredClone(user);
    user.hashed_password = 'new-password-hash';
    const verified = await settingsPage(confirmation, beforePasswordChange);
    assertStringIncludes(verified.body.textContent, 'Email verified!');
    assertEquals(user.email, email);
    assertEquals(user.hashed_password, 'new-password-hash');
    assertEquals((await authenticate())?.user.email, email);
    assertEquals(verified.querySelector('input[value="send-verification-code"]'), null);
    const unchanged = await settingsPage({ action: 'change-email', email });
    assertStringIncludes(unchanged.body.textContent, 'New email is the same as the current email.');
    await settingsPage({ action: 'send-verification-code' });
    assertEquals(recipients, [email, email]);

    auth.enableEmailVerification = false;
    user.extra.is_email_verified = false;
    const disabled = await settingsPage();
    assertEquals(disabled.querySelector('input[value="send-verification-code"]'), null);
    await settingsPage({ ...verification, 'verification-code': '123456' });
    assertEquals(user.extra.is_email_verified, false);
    assertEquals(user.email, email);
  } finally {
    auth.enableEmailVerification = enableEmailVerification;
    UserModel.getByEmail = getByEmail;
    UserModel.markEmailVerified = markEmailVerified;
    UserModel.update = update;
    VerificationCodeModel.create = create;
    VerificationCodeModel.validate = validate;
    EmailModel.sendVerificationEmail = sendVerificationEmail;
  }
});
