import type { Env } from './session';

const DEFAULT_FROM = 'MH Dunn Property <info@mhdunnproperty.net>';

/**
 * Send a transactional email via Resend. Returns false when no API key is
 * configured (so callers can degrade gracefully rather than fail).
 */
export async function sendEmail(
  env: Env,
  opts: { to: string; subject: string; html: string; text: string }
): Promise<boolean> {
  if (!env.RESEND_API_KEY) {
    console.error('sendEmail: RESEND_API_KEY is not set; no email was sent.');
    return false;
  }

  const from = env.MAIL_FROM || DEFAULT_FROM;
  let res: Response;
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [opts.to],
        subject: opts.subject,
        html: opts.html,
        text: opts.text,
      }),
    });
  } catch (err) {
    console.error(`sendEmail: request to Resend failed: ${(err as Error).message}`);
    return false;
  }

  if (!res.ok) {
    // Resend explains rejections in the body (e.g. an unverified sending
    // domain, which caps delivery to the account's own address). Without this
    // the caller only sees a bare false and the real reason is lost.
    const detail = await res.text().catch(() => '');
    console.error(`sendEmail: Resend rejected the message from "${from}" to "${opts.to}" — ${res.status} ${detail}`);
    return false;
  }

  return true;
}

/**
 * Pre 5 Day courtesy warning email sent to tenants who are 2+ months behind on
 * rent. Warns that a formal 5 Day Notice to Pay or Quit (735 ILCS 5/9-209)
 * will follow if the balance is not resolved.
 */
export function pre5DayNoticeEmail(opts: {
  tenantName: string;
  propertyAddress: string;
  unitNumber?: string;
  monthsBehind: number;
  totalOwed: string;
  companyName?: string;
  companyPhone?: string;
}) {
  const name = opts.tenantName || 'Tenant';
  const location = [opts.propertyAddress, opts.unitNumber ? `Unit ${opts.unitNumber}` : null].filter(Boolean).join(', ');
  const co = opts.companyName || 'MH Dunn Property';
  const phone = opts.companyPhone ? ` at ${opts.companyPhone}` : '';

  const text = [
    `Dear ${name},`,
    '',
    `This is a courtesy warning that your rent account at ${location} is currently past due in the amount of ${opts.totalOwed}, covering ${opts.monthsBehind} month${opts.monthsBehind > 1 ? 's' : ''} of unpaid rent.`,
    '',
    'We are reaching out before taking formal legal action. Under Illinois law (735 ILCS 5/9-209), a landlord may serve a 5 Day Notice to Pay or Quit when rent is past due. Once that formal notice is served, you will have only 5 days to pay the full balance or vacate the premises.',
    '',
    `Please contact our office${phone} immediately to make payment arrangements or discuss your situation. Our goal is to resolve this without legal action.`,
    '',
    'Thank you,',
    co,
  ].join('\n');

  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:24px;">${escapeHtml(co)}</div>
      <p style="margin:0 0 16px;font-size:15px;">Dear ${escapeHtml(name)},</p>
      <div style="background:#fef3f2;border:1px solid #fecdca;border-radius:10px;padding:16px 20px;margin:0 0 20px;">
        <p style="margin:0;font-size:14px;color:#912018;font-weight:600;">Courtesy Warning: Rent Past Due</p>
        <table style="width:100%;font-size:14px;color:#1b1a17;margin-top:12px;" cellpadding="0" cellspacing="0">
          <tr><td style="padding:4px 0;">Property</td><td style="padding:4px 0;text-align:right;font-weight:600;">${escapeHtml(location)}</td></tr>
          <tr><td style="padding:4px 0;">Months behind</td><td style="padding:4px 0;text-align:right;font-weight:600;">${opts.monthsBehind}</td></tr>
          <tr><td style="padding:4px 0;border-top:1px solid #fecdca;font-weight:600;">Total owed</td><td style="padding:4px 0;border-top:1px solid #fecdca;text-align:right;font-weight:600;">${escapeHtml(opts.totalOwed)}</td></tr>
        </table>
      </div>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
        We are reaching out before taking formal legal action. Under Illinois law (735 ILCS 5/9&#8209;209), a landlord may serve a <strong>5 Day Notice to Pay or Quit</strong> when rent is past due. Once that formal notice is served, you will have only 5 days to pay the full balance or vacate the premises.
      </p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
        Please contact our office${escapeHtml(phone)} immediately to make payment arrangements or discuss your situation. Our goal is to resolve this without legal action.
      </p>
      <p style="margin:24px 0 0;font-size:13px;color:#6b6a63;">Thank you,<br>${escapeHtml(co)}</p>
    </div>
  </div>`;

  return { subject: `Courtesy Warning: Rent Past Due at ${location}`, html, text };
}

/**
 * A free-form email the office writes to a tenant, wrapped in the app's branded
 * shell. The body is plain text the office typed; newlines become paragraphs.
 */
export function officeTenantEmail(body: string, name?: string) {
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const text = [greeting, '', body, '', '— MH Dunn Property'].join('\n');
  const paras = body
    .split(/\n{2,}/)
    .map(p => `<p style="margin:0 0 16px;font-size:15px;white-space:pre-wrap;">${escapeHtml(p)}</p>`)
    .join('');
  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:24px;">MH Dunn Property</div>
      <p style="margin:0 0 16px;font-size:15px;">${escapeHtml(greeting)}</p>
      ${paras}
      <p style="margin:24px 0 0;font-size:13px;color:#6b6a63;">MH Dunn Property</p>
    </div>
  </div>`;
  return { html, text };
}

/** Minimal HTML escape so a typed message can't inject markup into the email. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The one-time sign-in code email (email-based two-factor). */
export function loginCodeEmail(code: string, name?: string) {
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const text = [
    greeting,
    '',
    `Your MH Dunn Property sign-in code is: ${code}`,
    '',
    'Enter it on the sign-in page to finish logging in. It expires in 10 minutes.',
    "If you did not try to sign in, you can ignore this email and your account stays secure.",
  ].join('\n');
  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;text-align:center;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:8px;">MH Dunn Property</div>
      <p style="margin:0 0 20px;font-size:15px;color:#6b6a63;">${greeting} here is your sign-in code.</p>
      <div style="font-size:34px;letter-spacing:10px;font-weight:700;color:#24503f;background:#f2f5f2;border:1px solid #dfe7e1;border-radius:10px;padding:16px;">${code}</div>
      <p style="margin:20px 0 0;font-size:13px;color:#6b6a63;">Enter it on the sign-in page. It expires in 10 minutes. If this was not you, you can ignore this email.</p>
    </div>
  </div>`;
  return { html, text };
}

/** Password reset email, styled to match the app. */
export function passwordResetEmail(resetUrl: string, name?: string) {
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const text = [
    greeting,
    '',
    'We received a request to reset your MH Dunn Property password.',
    'Open this link to choose a new one:',
    resetUrl,
    '',
    'This link expires in one hour and can only be used once.',
    'If you did not request this, you can ignore this email. Your password will not change.',
  ].join('\n');

  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:24px;">MH Dunn Property</div>
      <p style="margin:0 0 16px;font-size:15px;">${greeting}</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
        We received a request to reset your password. Choose a new one using the button below.
      </p>
      <p style="margin:0 0 24px;">
        <a href="${resetUrl}"
           style="display:inline-block;background:#24503f;color:#ffffff;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:15px;font-weight:500;">
          Reset your password
        </a>
      </p>
      <p style="margin:0 0 16px;font-size:13px;color:#75726a;line-height:1.55;">
        This link expires in one hour and can only be used once. If the button does not work, paste this into your browser:
      </p>
      <p style="margin:0 0 24px;font-size:12px;color:#75726a;word-break:break-all;">${resetUrl}</p>
      <p style="margin:0;font-size:13px;color:#75726a;line-height:1.55;">
        If you did not request this, you can ignore this email. Your password will not change.
      </p>
    </div>
  </div>`;

  return { subject: 'Reset your MH Dunn Property password', html, text };
}

/** Monthly "your rent is due" reminder, sent on the rent due day. */
/** Email sent to a prospective tenant with their secure, no-login signing link. */
export function signingLinkEmail(url: string, name?: string) {
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const text = [
    greeting,
    '',
    'Your documents from MH Dunn Property are ready to review and sign.',
    'Open this secure link to view them and upload your signed copies. No account or password is needed:',
    url,
    '',
    'If you have any questions, just reply to this email or call the office.',
    '',
    'The MH Dunn Property Team',
  ].join('\n');

  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:24px;">MH Dunn Property</div>
      <p style="margin:0 0 16px;font-size:15px;">${greeting}</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
        Your documents are ready to review and sign. Open the secure link below to view them and upload your signed copies. No account or password is needed.
      </p>
      <p style="margin:0 0 24px;">
        <a href="${url}"
           style="display:inline-block;background:#24503f;color:#ffffff;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:15px;font-weight:500;">
          Review and sign your documents
        </a>
      </p>
      <p style="margin:0 0 16px;font-size:13px;color:#75726a;line-height:1.55;">
        If the button does not work, paste this into your browser:
      </p>
      <p style="margin:0 0 24px;font-size:12px;color:#75726a;word-break:break-all;">${url}</p>
      <p style="margin:0;font-size:13px;color:#75726a;line-height:1.55;">
        Questions? Just reply to this email or call the office.<br>The MH Dunn Property Team
      </p>
    </div>
  </div>`;

  return { subject: 'Your MH Dunn Property documents are ready to sign', html, text };
}

export function rentReminderEmail(opts: {
  monthLabel: string;
  portalUrl: string;
  paymentInstructions?: string;
  name?: string;
  lateFeeWarning?: string;
}) {
  const greeting = opts.name ? `Hi ${opts.name},` : 'Hi,';
  const instructions = (opts.paymentInstructions || '').trim();
  const feeWarning = (opts.lateFeeWarning || '').trim();

  const text = [
    greeting,
    '',
    `This is a friendly reminder that your rent for ${opts.monthLabel} is due today.`,
    instructions ? `\n${instructions}` : '',
    feeWarning ? `\n${feeWarning}` : '',
    '',
    `You can view your balance and payment details in your portal:`,
    opts.portalUrl,
    '',
    'Thank you,',
    'MH Dunn Property',
  ].filter((line) => line !== '').join('\n');

  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:24px;">MH Dunn Property</div>
      <p style="margin:0 0 16px;font-size:15px;">${greeting}</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
        This is a friendly reminder that your rent for <strong>${opts.monthLabel}</strong> is due today.
      </p>
      ${instructions ? `<p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#3a382f;background:#f2f1ea;border-radius:8px;padding:14px 16px;">${escapeHtml(instructions)}</p>` : ''}
      ${feeWarning ? `<p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#8b4513;background:#fdf6ee;border:1px solid #e8d5b7;border-radius:8px;padding:14px 16px;">${escapeHtml(feeWarning)}</p>` : ''}
      <p style="margin:0 0 24px;">
        <a href="${opts.portalUrl}"
           style="display:inline-block;background:#24503f;color:#ffffff;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:15px;font-weight:500;">
          View your portal
        </a>
      </p>
      <p style="margin:0;font-size:13px;color:#75726a;line-height:1.55;">
        Thank you,<br>MH Dunn Property
      </p>
    </div>
  </div>`;

  return { subject: `Your rent for ${opts.monthLabel} is due`, html, text };
}

/** Tell a tenant a check or money order did not clear, so the month is owed
 *  again. Sent automatically when a payment is set to Declined. */
export function paymentDeclinedEmail(opts: {
  monthLabel: string;
  amountLabel: string;
  portalUrl: string;
  phone: string;
  name?: string;
}) {
  const greeting = opts.name ? `Hi ${opts.name},` : 'Hi,';

  const text = [
    greeting,
    '',
    `We wanted to let you know that your ${opts.monthLabel} rent payment of ${opts.amountLabel} did not clear with the bank, so that month is showing as unpaid again on your account.`,
    '',
    `Please arrange payment at your earliest convenience. You can pay or check your balance in your resident portal, or call the office at ${opts.phone} with any questions.`,
    '',
    'Thank you,',
    'MH Dunn Property',
  ].join('\n');

  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:24px;">MH Dunn Property</div>
      <p style="margin:0 0 16px;font-size:15px;">${greeting}</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
        We wanted to let you know that your <strong>${escapeHtml(opts.monthLabel)}</strong> rent payment of <strong>${escapeHtml(opts.amountLabel)}</strong> did not clear with the bank, so that month is showing as unpaid again on your account.
      </p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.55;">
        Please arrange payment at your earliest convenience. You can pay or check your balance in your resident portal, or call the office at ${escapeHtml(opts.phone)} with any questions.
      </p>
      <p style="margin:0 0 24px;">
        <a href="${opts.portalUrl}"
           style="display:inline-block;background:#24503f;color:#ffffff;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:15px;font-weight:500;">
          View your portal
        </a>
      </p>
      <p style="margin:0;font-size:13px;color:#75726a;line-height:1.55;">
        Thank you,<br>MH Dunn Property
      </p>
    </div>
  </div>`;

  return { subject: `Your rent payment didn't clear`, html, text };
}

/** An itemized rent statement / invoice: rent owed plus any outstanding late
 *  fees, the total due, the due date, and how to pay. Sent on demand. */
export function rentStatementEmail(opts: {
  name?: string;
  propertyLabel: string;
  monthLabel: string;
  dueDateLabel: string;
  lineItems: { label: string; amount: number }[];
  total: number;
  paymentInstructions?: string;
  portalUrl: string;
  phone: string;
  /** Optional forward-looking note, e.g. a late-fee warning for the due-day send. */
  note?: string;
}) {
  const greeting = opts.name ? `Hi ${opts.name},` : 'Hi,';
  const money = (n: number) => '$' + Number(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const zelle = (opts.paymentInstructions || '').trim();
  const note = (opts.note || '').trim();

  const textLines = opts.lineItems.map((li) => `  ${li.label}: ${money(li.amount)}`);
  const text = [
    greeting,
    '',
    `Here is your rent statement for ${opts.propertyLabel}.`,
    '',
    ...textLines,
    `  TOTAL DUE: ${money(opts.total)}  (due ${opts.dueDateLabel})`,
    ...(note ? ['', note] : []),
    '',
    'How to pay:',
    '  Online: log in to your tenant portal and pay by bank transfer or credit/debit card.',
    ...(zelle ? [`  Zelle: ${zelle}`] : []),
    `  Payment link: prefer a link? Call us at ${opts.phone} and we will send one.`,
    '',
    `Your portal: ${opts.portalUrl}`,
    '',
    'Thank you,',
    'MH Dunn Property',
  ].join('\n');

  const rowsHtml = opts.lineItems.map((li) =>
    `<tr><td style="padding:9px 0;border-top:1px solid #eeece6;font-size:14px;color:#1b1a17;">${escapeHtml(li.label)}</td><td style="padding:9px 0;border-top:1px solid #eeece6;font-size:14px;color:#1b1a17;text-align:right;white-space:nowrap;">${money(li.amount)}</td></tr>`
  ).join('');

  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:4px;">MH Dunn Property</div>
      <p style="margin:0 0 20px;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#8a887f;">Rent Statement: ${escapeHtml(opts.propertyLabel)}</p>
      <p style="margin:0 0 16px;font-size:15px;">${greeting}</p>
      <table style="width:100%;border-collapse:collapse;margin:0 0 6px;">
        ${rowsHtml}
        <tr>
          <td style="padding:12px 0;border-top:2px solid #24503f;font-size:15px;font-weight:700;color:#24503f;">Total due</td>
          <td style="padding:12px 0;border-top:2px solid #24503f;font-size:15px;font-weight:700;color:#24503f;text-align:right;white-space:nowrap;">${money(opts.total)}</td>
        </tr>
      </table>
      <p style="margin:0 0 ${note ? '14px' : '22px'};font-size:13px;color:#75726a;">Due by <strong style="color:#1b1a17;">${escapeHtml(opts.dueDateLabel)}</strong>.</p>
      ${note ? `<p style="margin:0 0 22px;font-size:13px;color:#8a5a1b;background:#fdf6ec;border:1px solid #f0e2cb;border-radius:8px;padding:10px 12px;">${escapeHtml(note)}</p>` : ''}

      <p style="margin:0 0 8px;font-size:13px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#24503f;">How to pay</p>
      <ul style="margin:0 0 20px;padding-left:18px;font-size:14px;line-height:1.6;color:#3a382f;">
        <li><strong>Online.</strong> Log in to your tenant portal and pay by bank transfer or credit/debit card.</li>
        ${zelle ? `<li><strong>Zelle.</strong> ${escapeHtml(zelle)}</li>` : ''}
        <li><strong>Payment link.</strong> Prefer a link? Call us at <strong>${escapeHtml(opts.phone)}</strong> and we will send one.</li>
      </ul>

      <p style="margin:0 0 24px;">
        <a href="${opts.portalUrl}"
           style="display:inline-block;background:#24503f;color:#ffffff;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:15px;font-weight:500;">
          Pay in your portal
        </a>
      </p>
      <p style="margin:0;font-size:13px;color:#75726a;line-height:1.55;">Thank you,<br>MH Dunn Property</p>
    </div>
  </div>`;

  return { subject: `Rent statement for ${opts.monthLabel}: ${money(opts.total)} due`, html, text };
}

/** Lease status change notification to a tenant. */
export function leaseStatusEmail(opts: {
  name: string;
  propertyAddress: string;
  unitNumber?: string;
  statusLabel: string;
  effectiveDate: string;
  reason?: string;
  contact?: string;
}) {
  const greeting = `Hi ${opts.name},`;
  const unit = opts.unitNumber ? ` Unit ${opts.unitNumber}` : '';
  const location = `${opts.propertyAddress}${unit}`;
  const reasonLine = opts.reason ? `\nReason: ${opts.reason}\n` : '';
  const contactLine = opts.contact || 'MH Dunn Property';

  const text = [
    greeting,
    '',
    `Your lease information for ${location} has been updated.`,
    '',
    `New Status: ${opts.statusLabel}`,
    `Effective Date: ${opts.effectiveDate}`,
    reasonLine,
    'If you have any questions, please contact us.',
    '',
    contactLine,
  ].filter(l => l !== '').join('\n');

  const reasonBlock = opts.reason
    ? `<p style="margin:0 0 16px;font-size:14px;color:#3a382f;background:#f2f1ea;border-radius:8px;padding:12px 16px;">
        <strong>Reason:</strong> ${escapeHtml(opts.reason)}
      </p>`
    : '';

  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:24px;">MH Dunn Property</div>
      <p style="margin:0 0 16px;font-size:15px;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
        Your lease information for <strong>${escapeHtml(location)}</strong> has been updated.
      </p>
      <div style="margin:0 0 20px;background:#f4f5f3;border:1px solid #e2e0d8;border-radius:10px;padding:16px 20px;">
        <p style="margin:0 0 8px;font-size:14px;"><strong>New Status:</strong> ${escapeHtml(opts.statusLabel)}</p>
        <p style="margin:0;font-size:14px;"><strong>Effective Date:</strong> ${escapeHtml(opts.effectiveDate)}</p>
      </div>
      ${reasonBlock}
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
        If you have any questions, please contact MH Dunn Property.
      </p>
      <p style="margin:24px 0 0;font-size:13px;color:#6b6a63;">${escapeHtml(contactLine)}</p>
    </div>
  </div>`;

  return {
    subject: 'Your Lease Information Has Been Updated',
    html,
    text,
  };
}

/**
 * Invite email with a set-password link. Used for tenant/realtor/handyman portal
 * logins and, with kind 'account', for internal team members. The wording is the
 * only difference: portal invitees "sign in to their portal", team members get
 * "an account for the management app".
 */
export function portalInviteEmail(
  inviteUrl: string,
  name?: string,
  opts?: { companyName?: string; contact?: string; resend?: boolean; kind?: 'portal' | 'account' }
) {
  const companyName = opts?.companyName || 'MH Dunn Property';
  const contact = opts?.contact || '';
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const account = opts?.kind === 'account';
  const noun = account ? 'account' : 'portal';
  const heading = opts?.resend ? 'Set your password' : `Your ${companyName} ${noun} is ready`;
  const intro = opts?.resend
    ? `Here is a fresh link to set your password for your ${companyName} ${noun}.`
    : account
    ? `${companyName} has created your account for the management app. Set your password below to sign in.`
    : `${companyName} has set up your online portal. Set your password below, then sign in to manage everything in one place.`;
  const showBenefits = !account && !opts?.resend;

  const benefitsText = showBenefits ? `
What you can do in your portal:
- View your rent balance and payment history
- Submit and track maintenance requests
- Message the office directly
- Access your lease and documents anytime
` : '';

  const text = `${greeting}

${intro}

Set your password: ${inviteUrl}

This link expires in 7 days.
${benefitsText}
If you do not see this email in your inbox, please check your spam or junk folder, and add info@mhdunnproperty.net to your contacts so future messages arrive.

${companyName}${contact ? `\n${contact}` : ''}`;

  const html = `
<div style="background:#f4f5f3;padding:24px 12px;font-family:Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:#ffffff;border:1px solid #e2e0d8;border-radius:12px;">
      <tr><td style="padding:28px 32px 18px;border-bottom:1px solid #eeece6;">
        <div style="font-size:20px;font-weight:bold;color:#24503f;">${companyName}</div>
        ${contact ? `<div style="font-size:12px;color:#8a887f;margin-top:6px;">${contact}</div>` : ''}
      </td></tr>
      <tr><td style="padding:26px 32px 6px;">
        <div style="font-size:17px;font-weight:bold;color:#1c1a17;">${heading}</div>
        <p style="font-size:14px;color:#1c1a17;line-height:1.6;margin:14px 0 6px;">${greeting}</p>
        <p style="font-size:14px;color:#1c1a17;line-height:1.6;margin:0 0 20px;">${intro}</p>
        <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:#24503f;border-radius:8px;">
          <a href="${inviteUrl}" style="display:inline-block;padding:12px 26px;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;">Set your password</a>
        </td></tr></table>
        ${showBenefits ? `
        <div style="margin:24px 0 0;padding:16px 20px;background:#f4f5f3;border:1px solid #e2e0d8;border-radius:10px;">
          <p style="font-size:13px;font-weight:bold;color:#1c1a17;margin:0 0 10px;">What you can do in your portal:</p>
          <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
            <tr><td style="padding:4px 0;font-size:13px;color:#3a382f;">💰 View your rent balance and payment history</td></tr>
            <tr><td style="padding:4px 0;font-size:13px;color:#3a382f;">🔧 Submit and track maintenance requests</td></tr>
            <tr><td style="padding:4px 0;font-size:13px;color:#3a382f;">💬 Message the office directly</td></tr>
            <tr><td style="padding:4px 0;font-size:13px;color:#3a382f;">📄 Access your lease and documents anytime</td></tr>
          </table>
        </div>` : ''}
        <p style="font-size:12px;color:#8a887f;line-height:1.6;margin:20px 0 0;">This link expires in 7 days. If the button doesn't work, paste this address into your browser:<br><a href="${inviteUrl}" style="color:#24503f;word-break:break-all;">${inviteUrl}</a></p>
        <p style="font-size:12px;color:#8a887f;line-height:1.6;margin:12px 0 0;">Not in your inbox? Check your spam or junk folder, and add info@mhdunnproperty.net to your contacts so future messages arrive.</p>
      </td></tr>
      <tr><td style="padding:16px 32px;border-top:1px solid #eeece6;font-size:11px;color:#8a887f;">
        ${companyName}${contact ? ` &nbsp;&middot;&nbsp; ${contact}` : ''}
      </td></tr>
    </table>
  </td></tr></table>
</div>`.trim();

  return {
    subject: opts?.resend ? `Set your password — ${companyName}` : `Your ${companyName} ${noun}`,
    text,
    html,
  };
}

export function calendarEventEmail(opts: {
  type: 'created' | 'updated' | 'cancelled' | 'reminder';
  title: string;
  eventDate: string;
  propertyName?: string;
  unitLabel?: string;
  description?: string;
  category?: string;
  priority?: string;
  reminderInfo?: string;
}) {
  const TYPE_LABELS: Record<string, string> = {
    created: 'New Event Scheduled',
    updated: 'Event Updated',
    cancelled: 'Event Cancelled',
    reminder: 'Upcoming Event Reminder',
  };

  const heading = TYPE_LABELS[opts.type] || 'Calendar Event';
  const catLabel = opts.category ? opts.category.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : '';

  const rows: string[] = [];
  rows.push(`Event: ${opts.title}`);
  if (catLabel) rows.push(`Category: ${catLabel}`);
  rows.push(`Date: ${opts.eventDate}`);
  if (opts.propertyName) rows.push(`Property: ${opts.propertyName}`);
  if (opts.unitLabel) rows.push(`Unit: ${opts.unitLabel}`);
  if (opts.priority && opts.priority !== 'medium') rows.push(`Priority: ${opts.priority.charAt(0).toUpperCase() + opts.priority.slice(1)}`);
  if (opts.description) rows.push(`Description: ${opts.description}`);
  if (opts.reminderInfo) rows.push(`Reminder: ${opts.reminderInfo}`);

  const text = [heading, '', ...rows, '', '— MH Dunn Property'].join('\n');

  const detailRows = rows.map(r => {
    const [label, ...rest] = r.split(': ');
    const val = rest.join(': ');
    return `<tr><td style="padding:6px 0;font-size:14px;color:#8a887f;vertical-align:top;width:100px;">${escapeHtml(label)}</td><td style="padding:6px 0 6px 8px;font-size:14px;color:#1c1a17;">${escapeHtml(val)}</td></tr>`;
  }).join('');

  const html = `
<div style="background:#f4f5f3;padding:24px 12px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:#ffffff;border:1px solid #e2e0d8;border-radius:12px;">
      <tr><td style="padding:28px 32px 18px;border-bottom:1px solid #eeece6;">
        <div style="font-size:20px;font-weight:bold;color:#24503f;">MH Dunn Property</div>
      </td></tr>
      <tr><td style="padding:26px 32px 20px;">
        <div style="font-size:17px;font-weight:bold;color:#1c1a17;margin-bottom:16px;">${escapeHtml(heading)}</div>
        <table role="presentation" cellpadding="0" cellspacing="0" width="100%">${detailRows}</table>
      </td></tr>
      <tr><td style="padding:16px 32px;border-top:1px solid #eeece6;font-size:11px;color:#8a887f;">
        MH Dunn Property
      </td></tr>
    </table>
  </td></tr></table>
</div>`.trim();

  return { subject: `${heading}: ${opts.title}`, html, text };
}

/** Email sent to every tenant when a property announcement is created. */
export function announcementEmail(opts: {
  title: string;
  body: string;
  propertyName?: string;
  tenantName?: string;
}) {
  const greeting = opts.tenantName ? `Hi ${opts.tenantName},` : 'Hi,';
  const propLine = opts.propertyName ? `\nProperty: ${opts.propertyName}` : '';
  const isHtml = /<[a-z][\s\S]*>/i.test(opts.body);
  const plainBody = isHtml ? opts.body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : opts.body;
  const text = [greeting, '', opts.title, '', plainBody, propLine, '', '— MH Dunn Property'].join('\n');

  const bodyParas = isHtml
    ? `<div style="font-size:15px;line-height:1.55;">${opts.body}</div>`
    : opts.body
      .split(/\n{2,}/)
      .map(p => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;white-space:pre-wrap;">${escapeHtml(p)}</p>`)
      .join('');

  const propertyBadge = opts.propertyName
    ? `<div style="margin-bottom:18px;font-size:12px;color:#8a887f;">${escapeHtml(opts.propertyName)}</div>`
    : '';

  const html = `
<div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;">
    <div style="padding:28px 32px 18px;border-bottom:1px solid #eeece6;">
      <div style="font-size:20px;font-weight:bold;color:#24503f;">MH Dunn Property</div>
    </div>
    <div style="padding:26px 32px 24px;">
      <p style="margin:0 0 6px;font-size:15px;">${escapeHtml(greeting)}</p>
      ${propertyBadge}
      <div style="font-size:17px;font-weight:bold;color:#1c1a17;margin-bottom:14px;">${escapeHtml(opts.title)}</div>
      ${bodyParas}
      <a href="https://mhdunnproperty.net/portal" style="display:inline-block;margin-top:8px;padding:10px 24px;background:#24503f;color:#ffffff;text-decoration:none;border-radius:8px;font-size:14px;font-weight:600;">View in Portal</a>
    </div>
    <div style="padding:16px 32px;border-top:1px solid #eeece6;font-size:11px;color:#8a887f;">
      MH Dunn Property
    </div>
  </div>
</div>`.trim();

  return { subject: opts.title, html, text };
}

/**
 * A general reminder blast to a tenant (from the Reminders page). Plain text or
 * simple HTML; mirrors the announcement look with a "Reminder" badge.
 */
export function tenantReminderEmail(opts: {
  subject: string;
  message: string;
  tenantName?: string;
}) {
  const greeting = opts.tenantName ? `Hi ${opts.tenantName},` : 'Hi,';
  const isHtml = /<[a-z][\s\S]*>/i.test(opts.message);
  const plainBody = isHtml ? opts.message.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : opts.message;
  const text = [greeting, '', `Reminder: ${opts.subject}`, '', plainBody, '', '— MH Dunn Property'].join('\n');

  const bodyParas = isHtml
    ? `<div style="font-size:15px;line-height:1.55;">${opts.message}</div>`
    : opts.message
        .split(/\n{2,}/)
        .map(p => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;white-space:pre-wrap;">${escapeHtml(p)}</p>`)
        .join('');

  const html = `
<div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;">
    <div style="padding:28px 32px 18px;border-bottom:1px solid #eeece6;">
      <div style="font-size:20px;font-weight:bold;color:#24503f;">MH Dunn Property</div>
    </div>
    <div style="padding:26px 32px 24px;">
      <p style="margin:0 0 10px;font-size:15px;">${escapeHtml(greeting)}</p>
      <div style="display:inline-block;margin-bottom:12px;padding:3px 10px;background:#fff6e5;color:#9a7636;border-radius:999px;font-size:12px;font-weight:600;">Reminder</div>
      <div style="font-size:17px;font-weight:bold;color:#1c1a17;margin-bottom:14px;">${escapeHtml(opts.subject)}</div>
      ${bodyParas}
      <a href="https://mhdunnproperty.net/portal" style="display:inline-block;margin-top:8px;padding:10px 24px;background:#24503f;color:#ffffff;text-decoration:none;border-radius:8px;font-size:14px;font-weight:600;">View in Portal</a>
    </div>
    <div style="padding:16px 32px;border-top:1px solid #eeece6;font-size:11px;color:#8a887f;">
      MH Dunn Property
    </div>
  </div>
</div>`.trim();

  return { subject: `Reminder: ${opts.subject}`, html, text };
}

// ── Vendor invoice form emails ────────────────────────────────────────

/** Invite a vendor to fill out an invoice form via a secure link. */
export function vendorFormInviteEmail(opts: {
  url: string;
  vendorName?: string;
  jobTitle?: string;
  propertyAddress?: string;
}) {
  const greeting = opts.vendorName ? `Hi ${opts.vendorName},` : 'Hi,';
  const jobLine = opts.jobTitle ? `\nJob: ${opts.jobTitle}` : '';
  const propLine = opts.propertyAddress ? `\nProperty: ${opts.propertyAddress}` : '';

  const text = [
    greeting,
    '',
    'MH Dunn Property is requesting your invoice for work performed.',
    jobLine, propLine,
    '',
    'Please fill out the form at the link below. No account or password is needed.',
    opts.url,
    '',
    'Once we receive your submission, you will be notified by email when it is approved and when payment is sent.',
    '',
    'Thank you,',
    'MH Dunn Property',
  ].filter(l => l !== '').join('\n');

  const detailRows = [
    opts.jobTitle ? `<tr><td style="padding:4px 0;font-size:14px;color:#8a887f;">Job</td><td style="padding:4px 0 4px 12px;font-size:14px;color:#1c1a17;">${escapeHtml(opts.jobTitle)}</td></tr>` : '',
    opts.propertyAddress ? `<tr><td style="padding:4px 0;font-size:14px;color:#8a887f;">Property</td><td style="padding:4px 0 4px 12px;font-size:14px;color:#1c1a17;">${escapeHtml(opts.propertyAddress)}</td></tr>` : '',
  ].filter(Boolean).join('');

  const html = `
<div style="background:#f4f5f3;padding:24px 12px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:#ffffff;border:1px solid #e2e0d8;border-radius:12px;">
      <tr><td style="padding:28px 32px 18px;border-bottom:1px solid #eeece6;">
        <div style="font-size:20px;font-weight:bold;color:#24503f;">MH Dunn Property</div>
      </td></tr>
      <tr><td style="padding:26px 32px 20px;">
        <div style="font-size:17px;font-weight:bold;color:#1c1a17;margin-bottom:14px;">Invoice Request</div>
        <p style="font-size:14px;color:#1c1a17;line-height:1.6;margin:0 0 16px;">${escapeHtml(greeting)}</p>
        <p style="font-size:14px;color:#1c1a17;line-height:1.6;margin:0 0 16px;">We are requesting your invoice for work performed. Please fill out the short form below. No account or login is needed.</p>
        ${detailRows ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin-bottom:20px;">${detailRows}</table>` : ''}
        <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:#24503f;border-radius:8px;">
          <a href="${opts.url}" style="display:inline-block;padding:12px 26px;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;">Submit Your Invoice</a>
        </td></tr></table>
        <p style="font-size:12px;color:#8a887f;line-height:1.6;margin:20px 0 0;">If the button does not work, paste this into your browser:<br><a href="${opts.url}" style="color:#24503f;word-break:break-all;">${opts.url}</a></p>
      </td></tr>
      <tr><td style="padding:16px 32px;border-top:1px solid #eeece6;font-size:11px;color:#8a887f;">
        MH Dunn Property
      </td></tr>
    </table>
  </td></tr></table>
</div>`.trim();

  return { subject: 'Invoice request from MH Dunn Property', html, text };
}

/** Status notification sent to the vendor when their submission changes state. */
export function vendorSubmissionStatusEmail(opts: {
  vendorName?: string;
  status: 'received' | 'approved' | 'paid' | 'rejected';
  jobTitle?: string;
  amount?: number;
  rejectionReason?: string;
}) {
  const greeting = opts.vendorName ? `Hi ${opts.vendorName},` : 'Hi,';
  const headings: Record<string, string> = {
    received: 'Invoice Received',
    approved: 'Invoice Approved',
    paid: 'Payment Sent',
    rejected: 'Invoice Needs Revision',
  };
  const heading = headings[opts.status];
  const messages: Record<string, string> = {
    received: 'We have received your invoice and it is now under review. You will be notified once it is approved.',
    approved: 'Your invoice has been approved and payment will be processed shortly.',
    paid: `Payment has been sent${opts.amount ? ` for ${formatUSD(opts.amount)}` : ''}. Thank you for your work.`,
    rejected: opts.rejectionReason
      ? `Your invoice needs revision: ${opts.rejectionReason}. Please resubmit with the corrections.`
      : 'Your invoice needs revision. Please contact the office for details.',
  };
  const message = messages[opts.status];

  const text = [
    greeting, '', heading, '',
    opts.jobTitle ? `Job: ${opts.jobTitle}` : '',
    message, '',
    'Thank you,', 'MH Dunn Property',
  ].filter(l => l !== '').join('\n');

  const jobRow = opts.jobTitle
    ? `<p style="margin:0 0 12px;font-size:13px;color:#8a887f;">Job: ${escapeHtml(opts.jobTitle)}</p>` : '';

  const html = `
<div style="background:#f4f5f3;padding:24px 12px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:#ffffff;border:1px solid #e2e0d8;border-radius:12px;">
      <tr><td style="padding:28px 32px 18px;border-bottom:1px solid #eeece6;">
        <div style="font-size:20px;font-weight:bold;color:#24503f;">MH Dunn Property</div>
      </td></tr>
      <tr><td style="padding:26px 32px 20px;">
        <div style="font-size:17px;font-weight:bold;color:#1c1a17;margin-bottom:14px;">${heading}</div>
        <p style="font-size:14px;color:#1c1a17;line-height:1.6;margin:0 0 16px;">${escapeHtml(greeting)}</p>
        ${jobRow}
        <p style="font-size:14px;color:#1c1a17;line-height:1.6;margin:0 0 16px;">${escapeHtml(message)}</p>
      </td></tr>
      <tr><td style="padding:16px 32px;border-top:1px solid #eeece6;font-size:11px;color:#8a887f;">
        MH Dunn Property
      </td></tr>
    </table>
  </td></tr></table>
</div>`.trim();

  return { subject: `${heading} — MH Dunn Property`, html, text };
}

/**
 * Portal welcome email sent to existing tenants who already have a login,
 * introducing the features available in their portal.
 */
export function portalWelcomeEmail(opts: {
  name?: string;
  portalUrl: string;
  companyName?: string;
  contact?: string;
}) {
  const companyName = opts.companyName || 'MH Dunn Property';
  const greeting = opts.name ? `Hi ${opts.name},` : 'Hi,';

  const benefits = [
    { icon: '💰', title: 'View Your Balance', desc: 'See your rent balance, payment history, and upcoming amounts at a glance.' },
    { icon: '🔧', title: 'Submit Maintenance Requests', desc: 'Report issues directly from your phone. Track progress and get updates.' },
    { icon: '💬', title: 'Message the Office', desc: 'Send and receive messages without phone calls or email chains.' },
    { icon: '📄', title: 'Access Your Documents', desc: 'View your lease, receipts, and other important documents anytime.' },
  ];

  const text = [
    greeting,
    '',
    `Welcome to the ${companyName} tenant portal. Here is what you can do:`,
    '',
    ...benefits.map(b => `${b.icon} ${b.title}: ${b.desc}`),
    '',
    `Sign in anytime at: ${opts.portalUrl}`,
    '',
    `If you have questions, just reply to this email or contact the office.`,
    '',
    companyName,
    opts.contact || '',
  ].filter(l => l !== '').join('\n');

  const benefitRows = benefits.map(b =>
    `<tr><td style="padding:10px 14px 10px 0;vertical-align:top;font-size:22px;width:36px;">${b.icon}</td>` +
    `<td style="padding:10px 0;"><strong style="font-size:14px;color:#1c1a17;">${b.title}</strong>` +
    `<br><span style="font-size:13px;color:#6b6a63;line-height:1.5;">${b.desc}</span></td></tr>`
  ).join('');

  const html = `
<div style="background:#f4f5f3;padding:24px 12px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:#ffffff;border:1px solid #e2e0d8;border-radius:12px;">
      <tr><td style="padding:28px 32px 18px;border-bottom:1px solid #eeece6;">
        <div style="font-size:20px;font-weight:bold;color:#24503f;">${companyName}</div>
        ${opts.contact ? `<div style="font-size:12px;color:#8a887f;margin-top:6px;">${opts.contact}</div>` : ''}
      </td></tr>
      <tr><td style="padding:26px 32px 6px;">
        <div style="font-size:17px;font-weight:bold;color:#1c1a17;">Welcome to Your Tenant Portal</div>
        <p style="font-size:14px;color:#1c1a17;line-height:1.6;margin:14px 0 6px;">${greeting}</p>
        <p style="font-size:14px;color:#1c1a17;line-height:1.6;margin:0 0 20px;">
          Your tenant portal is ready. Here is everything you can do from your phone or computer:
        </p>
        <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin-bottom:20px;">
          ${benefitRows}
        </table>
        <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:#24503f;border-radius:8px;">
          <a href="${opts.portalUrl}" style="display:inline-block;padding:12px 26px;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;">Open Your Portal</a>
        </td></tr></table>
        <p style="font-size:12px;color:#8a887f;line-height:1.6;margin:20px 0 0;">Questions? Just reply to this email or contact the office.</p>
      </td></tr>
      <tr><td style="padding:16px 32px;border-top:1px solid #eeece6;font-size:11px;color:#8a887f;">
        ${companyName}${opts.contact ? ` &nbsp;&middot;&nbsp; ${opts.contact}` : ''}
      </td></tr>
    </table>
  </td></tr></table>
</div>`.trim();

  return {
    subject: `Welcome to your ${companyName} portal`,
    html,
    text,
  };
}

function formatUSD(n: number) { return `$${n.toFixed(2)}`; }

export function paymentLinkEmail(opts: {
  name: string;
  amount: number;
  fee: number;
  monthLabel: string;
  paymentUrl: string;
  note?: string;
}) {
  const total = opts.amount + opts.fee;
  const noteBlock = opts.note?.trim()
    ? `<p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#3a382f;background:#f2f1ea;border-radius:8px;padding:14px 16px;">${escapeHtml(opts.note.trim())}</p>`
    : '';

  const text = [
    `Hi ${opts.name},`,
    '',
    `You have a rent payment of ${formatUSD(opts.amount)} due for ${opts.monthLabel}.`,
    `A card processing fee of ${formatUSD(opts.fee)} applies, for a total of ${formatUSD(total)}.`,
    opts.note?.trim() ? `\nNote from management: ${opts.note.trim()}` : '',
    '',
    'Pay securely using the link below:',
    opts.paymentUrl,
    '',
    'This link expires in 24 hours. If you have any questions, contact the office.',
    '',
    'Thank you,',
    'MH Dunn Property',
  ].filter((line) => line !== '').join('\n');

  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:24px;">MH Dunn Property</div>
      <p style="margin:0 0 16px;font-size:15px;">Hi ${escapeHtml(opts.name)},</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
        You have a rent payment due for <strong>${escapeHtml(opts.monthLabel)}</strong>. Please use the secure link below to pay by card.
      </p>
      <div style="background:#f8f7f4;border:1px solid #e7e4dd;border-radius:10px;padding:16px 20px;margin:0 0 20px;">
        <table style="width:100%;font-size:14px;color:#1b1a17;" cellpadding="0" cellspacing="0">
          <tr><td style="padding:4px 0;">Rent</td><td style="padding:4px 0;text-align:right;font-weight:600;">${formatUSD(opts.amount)}</td></tr>
          <tr><td style="padding:4px 0;color:#75726a;">Card processing fee</td><td style="padding:4px 0;text-align:right;color:#75726a;">${formatUSD(opts.fee)}</td></tr>
          <tr><td style="padding:8px 0 0;border-top:1px solid #e7e4dd;font-weight:600;">Total</td><td style="padding:8px 0 0;border-top:1px solid #e7e4dd;text-align:right;font-weight:600;">${formatUSD(total)}</td></tr>
        </table>
      </div>
      ${noteBlock}
      <p style="margin:0 0 24px;text-align:center;">
        <a href="${opts.paymentUrl}"
           style="display:inline-block;background:#24503f;color:#ffffff;text-decoration:none;padding:14px 32px;border-radius:10px;font-size:15px;font-weight:600;">
          Pay ${formatUSD(total)} now
        </a>
      </p>
      <p style="margin:0 0 8px;font-size:13px;color:#75726a;line-height:1.55;">
        This link expires in 24 hours. You can also pay through your tenant portal at any time.
      </p>
      <p style="margin:0;font-size:13px;color:#75726a;line-height:1.55;">
        Thank you,<br>MH Dunn Property
      </p>
    </div>
  </div>`;

  return { subject: `Rent payment for ${opts.monthLabel}: ${formatUSD(total)}`, html, text };
}

export function paymentPlanCreatedEmail(opts: {
  name: string;
  totalAmount: number;
  numInstallments: number;
  frequency?: 'monthly' | 'weekly' | 'daily';
  firstDueDate: string;
  reason?: string;
  portalUrl: string;
  pdfUrl: string;
}) {
  const greeting = opts.name ? `Hi ${opts.name},` : 'Hi,';
  const reasonLine = opts.reason ? ` for ${opts.reason}` : '';
  const cadence = opts.frequency === 'weekly' ? 'weekly' : opts.frequency === 'daily' ? 'daily' : 'monthly';

  const text = [
    greeting,
    '',
    `A payment plan has been created on your account${reasonLine}.`,
    '',
    `Total: ${formatUSD(opts.totalAmount)}`,
    `Installments: ${opts.numInstallments} ${cadence} payments`,
    `First payment due: ${opts.firstDueDate}`,
    '',
    'These installments are in addition to your regular monthly rent.',
    '',
    'You can view the full schedule and download the agreement in your portal:',
    opts.portalUrl,
    '',
    'If you have questions about this plan, please contact the office.',
    '',
    'Thank you,',
    'MH Dunn Property',
  ].join('\n');

  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:24px;">MH Dunn Property</div>
      <p style="margin:0 0 16px;font-size:15px;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
        A payment plan has been created on your account${reasonLine ? ` <strong>${escapeHtml(reasonLine.trim())}</strong>` : ''}.
      </p>
      <div style="background:#f8f7f4;border:1px solid #e7e4dd;border-radius:10px;padding:16px 20px;margin:0 0 20px;">
        <table style="width:100%;font-size:14px;color:#1b1a17;" cellpadding="0" cellspacing="0">
          <tr><td style="padding:4px 0;">Total amount</td><td style="padding:4px 0;text-align:right;font-weight:600;">${formatUSD(opts.totalAmount)}</td></tr>
          <tr><td style="padding:4px 0;">Installments</td><td style="padding:4px 0;text-align:right;">${opts.numInstallments} ${cadence} payments</td></tr>
          <tr><td style="padding:4px 0;">First due date</td><td style="padding:4px 0;text-align:right;">${escapeHtml(opts.firstDueDate)}</td></tr>
        </table>
      </div>
      <p style="margin:0 0 20px;font-size:14px;color:#1b1a17;line-height:1.55;">
        These installments are <strong>in addition to your regular monthly rent</strong>.
      </p>
      <p style="margin:0 0 24px;text-align:center;">
        <a href="${opts.portalUrl}"
           style="display:inline-block;background:#24503f;color:#ffffff;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:15px;font-weight:500;">
          View payment plan
        </a>
      </p>
      <p style="margin:0 0 8px;font-size:13px;color:#75726a;line-height:1.55;">
        A formal agreement is attached to this plan in your portal. If you have any questions, please contact the office.
      </p>
      <p style="margin:0;font-size:13px;color:#75726a;line-height:1.55;">
        Thank you,<br>MH Dunn Property
      </p>
    </div>
  </div>`;

  return { subject: `Payment plan created: ${formatUSD(opts.totalAmount)} in ${opts.numInstallments} installments`, html, text };
}

export function installmentReminderEmail(opts: {
  name: string;
  installmentNumber: number;
  amount: number;
  dueDate: string;
  totalRemaining: number;
  portalUrl: string;
}) {
  const greeting = opts.name ? `Hi ${opts.name},` : 'Hi,';

  const text = [
    greeting,
    '',
    `This is a reminder that installment #${opts.installmentNumber} of your payment plan is due on ${opts.dueDate}.`,
    '',
    `Amount due: ${formatUSD(opts.amount)}`,
    `Remaining balance after this payment: ${formatUSD(opts.totalRemaining)}`,
    '',
    'This installment is in addition to your regular monthly rent, not a replacement for it.',
    '',
    'You can view your payment plan in your portal:',
    opts.portalUrl,
    '',
    'Thank you,',
    'MH Dunn Property',
  ].join('\n');

  const html = `
  <div style="background:#f6f5f1;padding:32px 16px;font-family:'Hanken Grotesk',Helvetica,Arial,sans-serif;color:#1b1a17;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e4dd;border-radius:12px;padding:32px;">
      <div style="font-family:Georgia,serif;font-size:20px;color:#1b1a17;margin-bottom:24px;">MH Dunn Property</div>
      <p style="margin:0 0 16px;font-size:15px;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
        Installment <strong>#${opts.installmentNumber}</strong> of your payment plan is due on <strong>${escapeHtml(opts.dueDate)}</strong>.
      </p>
      <div style="background:#f8f7f4;border:1px solid #e7e4dd;border-radius:10px;padding:16px 20px;margin:0 0 20px;">
        <table style="width:100%;font-size:14px;color:#1b1a17;" cellpadding="0" cellspacing="0">
          <tr><td style="padding:4px 0;">Amount due</td><td style="padding:4px 0;text-align:right;font-weight:600;">${formatUSD(opts.amount)}</td></tr>
          <tr><td style="padding:4px 0;color:#75726a;">Remaining after this</td><td style="padding:4px 0;text-align:right;color:#75726a;">${formatUSD(opts.totalRemaining)}</td></tr>
        </table>
      </div>
      <p style="margin:0 0 20px;font-size:14px;color:#1b1a17;line-height:1.55;">
        This installment is <strong>in addition to your regular monthly rent</strong>, not a replacement for it.
      </p>
      <p style="margin:0 0 24px;text-align:center;">
        <a href="${opts.portalUrl}"
           style="display:inline-block;background:#24503f;color:#ffffff;text-decoration:none;padding:11px 22px;border-radius:8px;font-size:15px;font-weight:500;">
          View payment plan
        </a>
      </p>
      <p style="margin:0;font-size:13px;color:#75726a;line-height:1.55;">
        Thank you,<br>MH Dunn Property
      </p>
    </div>
  </div>`;

  return { subject: `Payment plan installment #${opts.installmentNumber} due ${opts.dueDate}: ${formatUSD(opts.amount)}`, html, text };
}
