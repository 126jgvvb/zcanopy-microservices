const PRIMARY = '#b08d57';
const PRIMARY_DARK = '#8c6c3e';
const BG = '#f7f4ef';
const SURFACE = '#ffffff';
const TEXT = '#2e2416';
const MUTED = '#7a6b5d';
const BORDER = '#e6dfd4';

function baseTemplate(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    body { margin: 0; padding: 0; background-color: ${BG}; font-family: Arial, Helvetica, sans-serif; color: ${TEXT}; }
    .wrapper { width: 100%; padding: 24px 16px; }
    .card { max-width: 640px; margin: 0 auto; background: ${SURFACE}; border: 1px solid ${BORDER}; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 18px rgba(30, 20, 6, 0.08); }
    .header { background: ${PRIMARY}; padding: 24px; text-align: center; }
    .header h1 { color: #fff; margin: 0; font-size: 22px; font-weight: 600; letter-spacing: 0.4px; }
    .body { padding: 28px 24px 24px; }
    .title { font-size: 18px; font-weight: 700; margin-bottom: 12px; color: ${TEXT}; }
    .text { font-size: 15px; line-height: 1.6; color: ${MUTED}; margin-bottom: 16px; }
    .otp-box { background: ${BG}; border: 1px dashed ${PRIMARY}; border-radius: 10px; padding: 16px; text-align: center; margin: 18px 0; }
    .otp-code { font-size: 32px; font-weight: 800; color: ${PRIMARY_DARK}; letter-spacing: 6px; }
    .otp-label { font-size: 12px; color: ${MUTED}; text-transform: uppercase; letter-spacing: 1px; margin-top: 6px; }
    .footer { padding: 18px 24px; text-align: center; font-size: 12px; color: ${MUTED}; border-top: 1px solid ${BORDER}; background: #faf8f4; }
    .btn { display: inline-block; padding: 12px 20px; border-radius: 8px; background: ${PRIMARY}; color: #fff; text-decoration: none; font-weight: 600; font-size: 14px; }
    .info-box { background: ${BG}; border-left: 4px solid ${PRIMARY}; padding: 12px 14px; border-radius: 0 8px 8px 0; margin: 14px 0; font-size: 14px; color: ${TEXT}; }
    .label { font-weight: 700; color: ${TEXT}; }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="card">
      <div class="header">
        <h1>ZCanopy</h1>
      </div>
      <div class="body">
        ${body}
      </div>
      <div class="footer">
        &copy; ${new Date().getFullYear()} ZCanopy. All rights reserved.
      </div>
    </div>
  </div>
</body>
</html>`;
}

export function otpEmailHtml(payload: { otp: string; username?: string; ttlSeconds?: number; purpose?: string; email?: string }): string {
  const purpose = (payload.purpose || 'verification').replace(/-/g, ' ');
  const title = payload.username ? `Hi ${payload.username},` : 'Hello,';
  const expiryText = payload.ttlSeconds ? `This code expires in ${Math.round(payload.ttlSeconds / 60)} minute(s).` : 'This code is time-limited.';
  const intro = purpose === 'password reset'
    ? `Use this verification code to reset your password.`
    : `Use this verification code to complete your ${purpose}.`;

  const body = `
    <div class="title">${title}</div>
    <div class="text">${intro}</div>
    <div class="otp-box">
      <div class="otp-code">${payload.otp}</div>
      <div class="otp-label">Verification code</div>
    </div>
    <div class="text">${expiryText}</div>
    <div class="info-box">If you did not request this, please ignore this email or contact support if you have concerns.</div>
  `;

  return baseTemplate('ZCanopy Verification', body);
}

export function passwordResetEmailHtml(payload: { otp: string; username?: string; ttlSeconds?: number; email?: string }): string {
  const expiryText = payload.ttlSeconds ? `This code expires in ${Math.round(payload.ttlSeconds / 60)} minute(s).` : 'This code is time-limited.';

  const body = `
    <div class="title">Reset your password</div>
    <div class="text">We received a request to reset your ZCanopy account password. Use the code below to proceed.</div>
    <div class="otp-box">
      <div class="otp-code">${payload.otp}</div>
      <div class="otp-label">Reset code</div>
    </div>
    <div class="text">${expiryText}</div>
    <div class="info-box">If you did not request a password reset, you can safely ignore this email. Your account will remain unchanged.</div>
  `;

  return baseTemplate('Reset your ZCanopy password', body);
}

export function passwordChangedEmailHtml(_payload: { username?: string; email?: string }): string {
  const body = `
    <div class="title">Your password was changed</div>
    <div class="text">This is a confirmation that your ZCanopy account password was successfully changed.</div>
    <div class="info-box">If you did not make this change, please reset your password immediately or contact our support team.</div>
  `;

  return baseTemplate('ZCanopy password updated', body);
}

export function accountDeletedEmailHtml(payload: { username?: string; email?: string }): string {
  const title = payload.username ? `Hi ${payload.username},` : 'Hello,';

  const body = `
    <div class="title">Your ZCanopy account has been deleted</div>
    <div class="text">${title} This is a confirmation that your ZCanopy account has been permanently deleted.</div>
    <div class="info-box">If you did not request this deletion, please contact our support team immediately.</div>
  `;

  return baseTemplate('ZCanopy account deleted', body);
}

export function adminAlertEmailHtml(payload: { subject?: string; message: string; recipientName?: string }): string {
  const body = `
    <div class="title">${payload.subject || 'Important notification'}</div>
    <div class="text">${payload.message}</div>
    <div class="info-box">This message was sent from the ZCanopy admin panel. Please review and take action if needed.</div>
  `;

  return baseTemplate('ZCanopy admin notification', body);
}

export function brokerAccountCreatedEmailHtml(payload: { username: string; email: string; brokerCode: string }): string {
  const body = `
    <div class="title">Your broker account has been created</div>
    <div class="text">Welcome to ZCanopy, <span class="label">${payload.username}</span>. Your broker account has been created successfully.</div>
    <div class="info-box">
      <div><span class="label">Broker Code:</span> ${payload.brokerCode}</div>
    </div>
    <div class="text">Use this broker code when signing in to the broker dashboard. If you have any questions, reply to this email or contact support.</div>
  `;

  return baseTemplate('Welcome to ZCanopy', body);
}

export function brokerApprovalEmailHtml(payload: { username: string; email: string; brokerCode: string }): string {
  const body = `
    <div class="title">Your broker account has been approved</div>
    <div class="text">Congratulations <span class="label">${payload.username}</span>, your broker account has been approved.</div>
    <div class="info-box">
      <div><span class="label">Broker Code:</span> ${payload.brokerCode}</div>
    </div>
    <div class="text">You can now log in and start managing properties on ZCanopy.</div>
  `;

  return baseTemplate('ZCanopy broker approval', body);
}

export function brokerBookingDepositEmailHtml(payload: {
  username?: string;
  email: string;
  propertyTitle: string;
  customerName: string;
  customerPhone?: string;
  amount: number;
  transactionCode: string;
  bookingCode?: string;
  date: string;
}): string {
  const title = payload.username ? `Hi ${payload.username},` : 'Hello,';
  const date = new Date(payload.date).toLocaleString();
  const body = `
    <div class="title">Booking deposit received</div>
    <div class="text">${title} A customer has paid the booking fee for your property. The funds have been held in escrow until the customer approves the booking or the countdown expires.</div>
    <div class="info-box">
      <div><span class="label">Property:</span> ${payload.propertyTitle}</div>
      ${payload.bookingCode ? `<div><span class="label">Booking code:</span> ${payload.bookingCode}</div>` : ''}
      <div><span class="label">Amount received:</span> UGX ${payload.amount.toLocaleString()}</div>
      <div><span class="label">Customer:</span> ${payload.customerName}${payload.customerPhone ? ` (${payload.customerPhone})` : ''}</div>
      <div><span class="label">Transaction code:</span> ${payload.transactionCode}</div>
      <div><span class="label">Date:</span> ${date}</div>
    </div>
    <div class="text">You can review this booking in your broker dashboard. If the customer approves, the funds are released to your wallet; if the countdown expires, they are returned to the customer.</div>
  `;

  return baseTemplate('Booking deposit received', body);
}

export function brokerBookingDepositSmsBody(payload: {
  username?: string;
  propertyTitle: string;
  customerName: string;
  amount: number;
  transactionCode: string;
  bookingCode?: string;
}): string {
  const greeting = payload.username ? `Hi ${payload.username}, ` : 'Hello, ';
  return `${greeting}deposit received: UGX ${payload.amount} for property "${payload.propertyTitle}" from ${payload.customerName}. Held in escrow. Booking: ${payload.bookingCode || 'n/a'}. Txn: ${payload.transactionCode}.`;
}

export function paymentConfirmationEmailHtml(payload: { username?: string; email: string; invoice: { referenceNumber: string; transactionId: string; tier: string; amount: number; brokerCode: string; date: string; proofCode: string; }; }): string {
  const title = payload.username ? `Hi ${payload.username},` : 'Hello,';
  const { invoice } = payload;

  const body = `
    <div class="title">Payment confirmation</div>
    <div class="text">${title} Your payment for <span class="label">${invoice.tier}</span> subscription was successful.</div>
    <div class="info-box">
      <div><span class="label">Amount:</span> UGX ${invoice.amount.toLocaleString()}</div>
      <div><span class="label">Reference:</span> ${invoice.referenceNumber}</div>
      <div><span class="label">Transaction ID:</span> ${invoice.transactionId}</div>
      <div><span class="label">Broker Code:</span> ${invoice.brokerCode}</div>
      <div><span class="label">Date:</span> ${invoice.date}</div>
      <div><span class="label">Proof Code:</span> ${invoice.proofCode}</div>
    </div>
    <div class="text">Keep this email for your records. If you have any questions, contact our support team.</div>
  `;

  return baseTemplate('ZCanopy payment confirmation', body);
}

export function propertyPaymentConfirmationEmailHtml(payload: { username?: string; email: string; invoice: { customerPhone: string; customerName: string; amount: number; recipientPhone: string; recipientName: string; transactionCode: string; date: string; }; }): string {
  const title = payload.username ? `Hi ${payload.username},` : 'Hello,';
  const { invoice } = payload;

  const body = `
    <div class="title">Property payment confirmation</div>
    <div class="text">${title} Your property payment was successful.</div>
    <div class="info-box">
      <div><span class="label">Amount:</span> UGX ${invoice.amount.toLocaleString()}</div>
      <div><span class="label">Transaction Code:</span> ${invoice.transactionCode}</div>
      <div><span class="label">Date:</span> ${invoice.date}</div>
      <div><span class="label">Customer:</span> ${invoice.customerName} (${invoice.customerPhone})</div>
      <div><span class="label">Recipient:</span> ${invoice.recipientName} (${invoice.recipientPhone})</div>
    </div>
    <div class="text">Keep this email for your records. If you have any questions, contact our support team.</div>
  `;

  return baseTemplate('ZCanopy property payment confirmation', body);
}

export function bookingConfirmationEmailHtml(payload: { username?: string; email: string; propertyTitle: string; location?: string; amount: number; transactionCode: string; bookingCode: string; date: string; status?: string; brokerPhone: string }): string {
  const title = payload.username ? `Hi ${payload.username},` : 'Hello,';
  const statusText = payload.status === 'pending_payment' ? 'Your booking is pending payment confirmation.' : 'Your booking has been confirmed.';

  const body = `
    <div class="title">Booking confirmation</div>
    <div class="text">${title} ${statusText}</div>
    <div class="info-box">
      <div><span class="label">Property:</span> ${payload.propertyTitle}</div>
      ${payload.location ? `<div><span class="label">Location:</span> ${payload.location}</div>` : ''}
      <div><span class="label">Amount:</span> UGX ${payload.amount.toLocaleString()}</div>
      <div><span class="label">Transaction Code:</span> ${payload.transactionCode}</div>
      <div><span class="label">Booking Code:</span> ${payload.bookingCode}</div>
      <div><span class="label">Date:</span> ${payload.date}</div>
      <div><span class="label">Broker Phone:</span> ${payload.brokerPhone}</div>
    </div>
    <div class="text">Use your <span class="label">Booking Code (${payload.bookingCode})</span> to retrieve your booking details later. Keep this email for your records. If you have any questions, contact our support team.</div>
  `;

  return baseTemplate('ZCanopy booking confirmation', body);
}

export function bookingConfirmationSmsBody(payload: { username?: string; propertyTitle: string; amount: number; bookingCode: string; date: string; status?: string; brokerPhone: string }): string {
  const greeting = payload.username ? `Hi ${payload.username}, ` : 'Hello, ';
  const statusText = payload.status === 'pending_payment' ? 'Booking pending payment. ' : 'Booking confirmed. ';
  return `${greeting}${statusText}Property: ${payload.propertyTitle}. Amount: UGX ${payload.amount}. Booking Code: ${payload.bookingCode}. Date: ${payload.date}. Broker Phone: ${payload.brokerPhone}. Use this code to retrieve your booking later.`;
}

export function propertyCreatedEmailHtml(payload: { username?: string; email?: string; title: string; location?: string; price?: number; brokerBookingFee?: number; imageUrl?: string | null; lat?: number | null; lng?: number | null; createdAt?: string }): string {
  const title = payload.username ? `Hi ${payload.username},` : 'Hello,';
  const dateLabel = payload.createdAt ? new Date(payload.createdAt).toLocaleString() : '';
  const mapUrl = payload.lat && payload.lng ? `https://www.google.com/maps/search/?api=1&query=${payload.lat},${payload.lng}` : null;

  const body = `
    <div class="title">Property uploaded successfully</div>
    <div class="text">${title} Your property <span class="label">${payload.title}</span> has been uploaded successfully and is now live on ZCanopy.</div>
    <div class="info-box">
      ${payload.location ? `<div><span class="label">Location:</span> ${payload.location}</div>` : ''}
      ${typeof payload.price === 'number' ? `<div><span class="label">Price:</span> UGX ${payload.price.toLocaleString()}</div>` : ''}
      ${typeof payload.brokerBookingFee === 'number' ? `<div><span class="label">Broker booking fee:</span> UGX ${payload.brokerBookingFee.toLocaleString()}</div>` : ''}
      ${dateLabel ? `<div><span class="label">Uploaded on:</span> ${dateLabel}</div>` : ''}
      ${mapUrl ? `<div><span class="label">Map:</span> <a href="${mapUrl}" target="_blank">View on map</a></div>` : ''}
    </div>
    ${payload.imageUrl ? `<div class="text"><img src="${payload.imageUrl}" alt="Property image" style="max-width:100%;border-radius:8px;margin-top:8px;" /></div>` : ''}
    <div class="text">You can manage this property from your broker dashboard. If you need to make changes, you can edit or remove it anytime.</div>
  `;

  return baseTemplate('Property uploaded', body);
}

export function propertyUpdatedEmailHtml(payload: { username?: string; email?: string; title: string; location?: string; price?: number; brokerBookingFee?: number; imageUrl?: string | null; lat?: number | null; lng?: number | null; updatedAt?: string }): string {
  const title = payload.username ? `Hi ${payload.username},` : 'Hello,';
  const dateLabel = payload.updatedAt ? new Date(payload.updatedAt).toLocaleString() : '';
  const mapUrl = payload.lat && payload.lng ? `https://www.google.com/maps/search/?api=1&query=${payload.lat},${payload.lng}` : null;

  const body = `
    <div class="title">Property updated</div>
    <div class="text">${title} Your property <span class="label">${payload.title}</span> has been updated successfully.</div>
    <div class="info-box">
      ${payload.location ? `<div><span class="label">Location:</span> ${payload.location}</div>` : ''}
      ${typeof payload.price === 'number' ? `<div><span class="label">Price:</span> UGX ${payload.price.toLocaleString()}</div>` : ''}
      ${typeof payload.brokerBookingFee === 'number' ? `<div><span class="label">Broker booking fee:</span> UGX ${payload.brokerBookingFee.toLocaleString()}</div>` : ''}
      ${dateLabel ? `<div><span class="label">Updated on:</span> ${dateLabel}</div>` : ''}
      ${mapUrl ? `<div><span class="label">Map:</span> <a href="${mapUrl}" target="_blank">View on map</a></div>` : ''}
    </div>
    ${payload.imageUrl ? `<div class="text"><img src="${payload.imageUrl}" alt="Property image" style="max-width:100%;border-radius:8px;margin-top:8px;" /></div>` : ''}
    <div class="text">If you did not make these changes, please review your property details in the broker dashboard and contact support if needed.</div>
  `;

  return baseTemplate('Property updated', body);
}

export function propertyDeletedEmailHtml(payload: { username?: string; email: string; title: string }): string {
  const title = payload.username ? `Hi ${payload.username},` : 'Hello,';

  const body = `
    <div class="title">Property removed</div>
    <div class="text">${title} Your property <span class="label">${payload.title}</span> has been removed from ZCanopy.</div>
    <div class="text">If this was not expected, please contact our support team for assistance.</div>
  `;

  return baseTemplate('Property removed', body);
}

export function adminWithdrawalOtpEmailHtml(payload: { otp: string; username?: string; ttlSeconds?: number; amount?: number; walletType?: string; email?: string }): string {
  const title = payload.username ? `Hi ${payload.username},` : 'Hello,';
  const amountText = payload.amount ? `UGX ${Number(payload.amount).toLocaleString()}` : 'the requested amount';
  const walletLabel = payload.walletType === 'platform_commission' ? 'Platform Commission Wallet' : 'Admin Wallet';
  const expiryText = payload.ttlSeconds ? `This code expires in ${Math.round(payload.ttlSeconds / 60)} minute(s).` : 'This code is time-limited.';

  const body = `
    <div class="title">Withdrawal verification</div>
    <div class="text">${title} A withdrawal of <span class="label">${amountText}</span> was requested from the <span class="label">${walletLabel}</span>.</div>
    <div class="text">To authorize this transaction, please use the verification code below:</div>
    <div class="otp-box">
      <div class="otp-code">${payload.otp}</div>
      <div class="otp-label">Withdrawal code</div>
    </div>
    <div class="text">${expiryText}</div>
    <div class="info-box">
      <div><span class="label">Amount:</span> ${amountText}</div>
      <div><span class="label">Wallet:</span> ${walletLabel}</div>
      <div><span class="label">Requested at:</span> ${new Date().toLocaleString()}</div>
    </div>
    <div class="text">If you did not request this withdrawal, please <strong>do not share this code</strong> and contact support immediately.</div>
  `;

  return baseTemplate('ZCanopy withdrawal verification', body);
}

/**
 * Demand opportunity alert sent to a broker.
 *
 * The payload is aggregate by construction: counts, price bands and areas only.
 * No searcher name, phone, email or device id is ever included — see
 * `assertNoPii` in the property service's OpportunityAlertService.
 */
export interface DemandOpportunityPayload {
  opportunity?: {
    area?: string;
    subCounty?: string;
    district?: string;
    propertyType?: string;
    listingKind?: string;
    priceBand?: { min?: number | null; max?: number | null };
  };
  demand?: {
    searches?: number;
    distinctSearchers?: number;
    windowDays?: number;
  };
  results?: {
    bestScore?: number;
    weakRatio?: number;
  };
  yourFit?: {
    categorySimilarity?: number;
    priceBandMatch?: number;
    avgRating?: number | null;
    activeListings?: number;
  };
  severity?: 'hard' | 'soft';
}

function formatPrice(value?: number | null): string {
  if (!value) return '';
  return `UGX ${Math.round(value / 1000).toLocaleString()}k`;
}

export function demandOpportunityEmailHtml(payload: { username?: string; data?: DemandOpportunityPayload }): string {
  const title = payload.username ? `Hi ${payload.username},` : 'Hello,';
  const data = payload.data || {};
  const opportunity = data.opportunity || {};
  const demand = data.demand || {};
  const results = data.results || {};
  const fit = data.yourFit || {};

  const kind = opportunity.listingKind === 'sale' ? 'to buy' : 'to rent';
  const category = opportunity.propertyType || 'properties';
  const area = opportunity.area || opportunity.district || 'your area';
  const band = [formatPrice(opportunity.priceBand?.min), formatPrice(opportunity.priceBand?.max)].filter(Boolean).join(' – ');
  const headline =
    data.severity === 'hard'
      ? 'searchers found no listing that fit, so this demand is currently unserved'
      : 'most listings shown to them scored poorly against what they asked for';

  const body = `
    <div class="title">New demand you could serve in ${area}</div>
    <div class="text">${title} ZCanopy detected repeat searches for <span class="label">${category}</span> ${kind} in <span class="label">${area}</span>${band ? ` around <span class="label">${band}</span>` : ''} — and ${headline}.</div>
    <div class="info-box">
      <div><span class="label">Distinct seekers:</span> ${Number(demand.distinctSearchers ?? 0).toLocaleString()}</div>
      <div><span class="label">Searches:</span> ${Number(demand.searches ?? 0).toLocaleString()} in the last ${Number(demand.windowDays ?? 7)} days</div>
      <div><span class="label">Best result shown:</span> ${Number(results.bestScore ?? 0).toFixed(0)}/100 match score</div>
      ${typeof results.weakRatio === 'number' ? `<div><span class="label">Weak results:</span> ${Math.round(results.weakRatio * 100)}%</div>` : ''}
    </div>
    <div class="text">Your portfolio is a strong fit for this request:</div>
    <div class="info-box">
      <div><span class="label">Category match:</span> ${Math.round(Number(fit.categorySimilarity ?? 0) * 100)}%</div>
      <div><span class="label">Price band match:</span> ${Math.round(Number(fit.priceBandMatch ?? 0) * 100)}%</div>
      <div><span class="label">Active listings in area:</span> ${Number(fit.activeListings ?? 0)}</div>
      ${fit.avgRating ? `<div><span class="label">Average rating:</span> ${Number(fit.avgRating).toFixed(1)}/5</div>` : ''}
    </div>
    <div class="text">If you have anything available that fits, list it now — these searchers are still looking. Open <strong>ZCanopy Broker → Demand opportunities</strong> for the full list.</div>
    <div class="text" style="font-size:13px;color:${MUTED}">In line with our privacy policy, this alert only reports aggregate search volume. No searcher name, phone number or account detail is shared.</div>
  `;

  return baseTemplate('Demand opportunity on ZCanopy', body);
}
