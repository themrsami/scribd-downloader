// Explains why a Scribd embed page showed no document pages.

const has = (text, markers) => markers.some((marker) => text.includes(marker));

/** Returns { code, message } from what the page shows. */
export function classifyLoadFailure(title, bodyText, currentUrl) {
  const url = String(currentUrl || '').toLowerCase();
  const combined = `${String(title || '').toLowerCase()}\n${String(bodyText || '').toLowerCase()}`;

  if (
    has(combined, [
      'just a moment',
      'checking your browser',
      'verify you are human',
      'attention required',
      'cf-chl',
      'enable javascript and cookies',
    ])
  ) {
    return {
      code: 'bot-check',
      message: 'Scribd is showing a "verify you are human" check. Open scribd.com in a tab, pass the check, then try again.',
    };
  }
  if (has(combined, ['access denied', '403 forbidden', 'blocked'])) {
    return {
      code: 'denied',
      message: 'Scribd denied access from this network. VPNs and data-centre IP addresses are often blocked.',
    };
  }
  if (
    has(combined, [
      'document not found',
      "can't display this document",
      'can’t display this document',
      'page not found',
      '404',
      'no longer available',
      'has been removed',
    ])
  ) {
    return { code: 'not-found', message: 'The document was not found. It may have been deleted or made private.' };
  }
  if (url.includes('secret_password')) {
    return { code: 'bad-password', message: 'The secret_password in this shared link may be wrong or expired.' };
  }
  if (combined.includes('private')) {
    return {
      code: 'private',
      message: 'The document is private. Use the full shared link, including its secret_password part.',
    };
  }
  if (url.includes('/login') || combined.includes('log in') || combined.includes('sign in')) {
    return { code: 'login', message: 'Scribd asked for a login. This document may need a Scribd account.' };
  }
  return {
    code: 'no-pages',
    message: 'The Scribd viewer did not load any pages. The connection may be slow, or Scribd may be busy. Try again.',
  };
}
