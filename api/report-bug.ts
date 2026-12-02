import { billingKey, getBillingRedis, validDeviceId } from '../server/billing.js';

export const config = {
  maxDuration: 30,
};

type Trigger = 'ocr_error' | 'total_mismatch';
type Platform = 'web' | 'ios' | 'android' | 'unknown';
type AllowedMime = 'image/jpeg' | 'image/png' | 'image/webp';

interface DiagnosticItem {
  name: string;
  price: number;
  quantity: number;
}

interface DiagnosticAdjustment {
  name: string;
  value: number;
  included?: boolean;
}

interface BillDiagnostics {
  category: string;
  currencySymbol: string;
  items: DiagnosticItem[];
  adjustments: DiagnosticAdjustment[];
  tipInput: number;
  tipType: 'percentage' | 'flat';
  tipAmount: number;
  computedTotal: number;
  expectedTotal: number;
  diff: number;
}

interface ParsedImage {
  mimeType: AllowedMime;
  bytes: Uint8Array<ArrayBuffer>;
  filename: string;
}

interface ValidatedReport {
  deviceId: string;
  trigger: Trigger;
  appVersion: string;
  platform: Platform;
  note?: string;
  ocrError?: string;
  billDiagnostics?: BillDiagnostics;
  image?: ParsedImage;
}

const MAX_DEVICE_ID_LENGTH = 128;
const MAX_NOTE_LENGTH = 500;
const MAX_ITEMS = 100;
const MAX_ADJUSTMENTS = 30;
const MAX_IMAGE_BYTES = 350 * 1024;
const DEVICE_HOURLY_LIMIT = 3;
const DEVICE_TTL_SECONDS = 3600;
const IP_DAILY_LIMIT = 10;
const IP_TTL_SECONDS = 86400;
const TELEGRAM_TIMEOUT_MS = 15000;
const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
const TELEGRAM_MAX_CAPTION_LENGTH = 1024;

const ALLOWED_MIMES = new Map<AllowedMime, string>([
  ['image/jpeg', 'bill.jpg'],
  ['image/png', 'bill.png'],
  ['image/webp', 'bill.webp'],
]);

const UNAVAILABLE_ERROR = {
  error: 'REPORT_UNAVAILABLE',
  message: 'Could not send report right now. Please try again later.',
};

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function truncateEscaped(escapedText: string, maxLen: number): string {
  if (escapedText.length <= maxLen) return escapedText;
  const suffix = '…';
  let cut = Math.max(0, maxLen - suffix.length);
  const lastAmp = escapedText.lastIndexOf('&', cut - 1);
  if (lastAmp !== -1) {
    const semi = escapedText.indexOf(';', lastAmp);
    if (semi === -1 || semi >= cut) {
      cut = lastAmp;
    }
  }
  return escapedText.slice(0, cut) + suffix;
}

function joinLinesWithinLimit(lines: string[], maxLen: number): string {
  const truncatedNote = '\n… (truncated)';
  const out: string[] = [];
  let length = 0;

  for (const line of lines) {
    const addition = out.length === 0 ? line.length : line.length + 1;
    if (length + addition <= maxLen) {
      out.push(line);
      length += addition;
      continue;
    }

    if (out.length === 0) {
      return truncateEscaped(line, maxLen);
    }

    while (out.length > 0 && length + truncatedNote.length > maxLen) {
      const removed = out.pop()!;
      length -= out.length === 0 ? removed.length : removed.length + 1;
    }
    return out.length > 0 ? out.join('\n') + truncatedNote : truncatedNote.trim();
  }

  return out.join('\n');
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function formatAmount(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function extractClientIp(headers: Record<string, unknown> | undefined): string {
  if (!headers) return 'unknown';
  const forwarded = headers['x-forwarded-for'];
  const rawForwarded = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (typeof rawForwarded === 'string') {
    const first = rawForwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  return 'unknown';
}

function parseImage(rawImage: unknown): { image?: ParsedImage; status?: number; errorBody?: Record<string, string> } {
  if (rawImage === undefined || rawImage === null || rawImage === '') {
    return {};
  }
  if (typeof rawImage !== 'string') {
    return { status: 400, errorBody: { error: 'Invalid image format. Expected base64 data URL.' } };
  }

  const match = rawImage.match(/^data:([^;]+);base64,(.*)$/s);
  if (!match) {
    return { status: 400, errorBody: { error: 'Invalid image format. Expected base64 data URL.' } };
  }

  const mime = match[1] as AllowedMime;
  const filename = ALLOWED_MIMES.get(mime);
  if (!filename) {
    return {
      status: 400,
      errorBody: { error: 'Unsupported image MIME type. Allowed: image/jpeg, image/png, image/webp.' },
    };
  }

  const cleaned = match[2]!.replace(/\s+/g, '');
  if (!cleaned || !BASE64_PATTERN.test(cleaned)) {
    return { status: 400, errorBody: { error: 'Malformed base64 image data.' } };
  }

  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const decodedLength = (cleaned.length * 3) / 4 - padding;
  if (decodedLength <= 0) {
    return { status: 400, errorBody: { error: 'Malformed base64 image data.' } };
  }
  if (decodedLength > MAX_IMAGE_BYTES) {
    return {
      status: 413,
      errorBody: {
        error: 'IMAGE_TOO_LARGE',
        message: 'Attached photo exceeds the 350 KB limit.',
      },
    };
  }

  const decoded = Buffer.from(cleaned, 'base64');
  const bytes = new Uint8Array(new ArrayBuffer(decoded.byteLength));
  bytes.set(decoded);
  return { image: { mimeType: mime, bytes, filename } };
}

function validateBody(rawBody: unknown): { report?: ValidatedReport; status?: number; errorBody?: Record<string, string> } {
  const body = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Record<string, unknown>;

  if (!validDeviceId(body.deviceId)) {
    return { status: 400, errorBody: { error: 'Missing or invalid deviceId' } };
  }
  const deviceId = body.deviceId.trim();
  if (deviceId.length > MAX_DEVICE_ID_LENGTH) {
    return { status: 400, errorBody: { error: 'Missing or invalid deviceId' } };
  }

  if (body.trigger !== 'ocr_error' && body.trigger !== 'total_mismatch') {
    return { status: 400, errorBody: { error: 'Invalid trigger' } };
  }
  const trigger: Trigger = body.trigger;

  let note: string | undefined;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string') {
      return { status: 400, errorBody: { error: 'Invalid note' } };
    }
    const trimmed = body.note.trim();
    if (trimmed.length > MAX_NOTE_LENGTH) {
      return { status: 400, errorBody: { error: `Note exceeds maximum length of ${MAX_NOTE_LENGTH} characters.` } };
    }
    if (trimmed.length > 0) {
      note = trimmed;
    }
  }

  let ocrError: string | undefined;
  if (trigger === 'ocr_error' && body.ocrError !== undefined && body.ocrError !== null) {
    if (typeof body.ocrError !== 'string') {
      return { status: 400, errorBody: { error: 'Invalid ocrError' } };
    }
    const trimmed = body.ocrError.trim();
    if (trimmed.length > 0) {
      ocrError = trimmed.slice(0, 1000);
    }
  }

  let billDiagnostics: BillDiagnostics | undefined;
  if (trigger === 'total_mismatch' && body.billDiagnostics !== undefined && body.billDiagnostics !== null) {
    if (typeof body.billDiagnostics !== 'object' || Array.isArray(body.billDiagnostics)) {
      return { status: 400, errorBody: { error: 'Invalid billDiagnostics' } };
    }
    const rawDiag = body.billDiagnostics as Record<string, unknown>;

    const rawItems = rawDiag.items ?? [];
    if (!Array.isArray(rawItems)) {
      return { status: 400, errorBody: { error: 'Invalid billDiagnostics.items' } };
    }
    if (rawItems.length > MAX_ITEMS) {
      return { status: 400, errorBody: { error: `Too many items (max ${MAX_ITEMS}).` } };
    }

    const rawAdjustments = rawDiag.adjustments ?? [];
    if (!Array.isArray(rawAdjustments)) {
      return { status: 400, errorBody: { error: 'Invalid billDiagnostics.adjustments' } };
    }
    if (rawAdjustments.length > MAX_ADJUSTMENTS) {
      return { status: 400, errorBody: { error: `Too many adjustments (max ${MAX_ADJUSTMENTS}).` } };
    }

    const items: DiagnosticItem[] = rawItems.map((entry) => {
      const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
      return {
        name: typeof item.name === 'string' ? item.name.trim().slice(0, 200) : '',
        price: finiteNumber(item.price, 0),
        quantity: finiteNumber(item.quantity, 1),
      };
    });

    const adjustments: DiagnosticAdjustment[] = rawAdjustments.map((entry) => {
      const adj = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
      const whitelisted: DiagnosticAdjustment = {
        name: typeof adj.name === 'string' ? adj.name.trim().slice(0, 200) : '',
        value: finiteNumber(adj.value, 0),
      };
      if (typeof adj.included === 'boolean') {
        whitelisted.included = adj.included;
      }
      return whitelisted;
    });

    billDiagnostics = {
      category: typeof rawDiag.category === 'string' ? rawDiag.category.trim().slice(0, 64) : 'general',
      currencySymbol: typeof rawDiag.currencySymbol === 'string' ? rawDiag.currencySymbol.trim().slice(0, 16) : '',
      items,
      adjustments,
      tipInput: finiteNumber(rawDiag.tipInput, 0),
      tipType: rawDiag.tipType === 'flat' ? 'flat' : 'percentage',
      tipAmount: finiteNumber(rawDiag.tipAmount, 0),
      computedTotal: finiteNumber(rawDiag.computedTotal, 0),
      expectedTotal: finiteNumber(rawDiag.expectedTotal, 0),
      diff: finiteNumber(rawDiag.diff, 0),
    };
  }

  const imageResult = parseImage(body.image);
  if (imageResult.status) {
    return { status: imageResult.status, errorBody: imageResult.errorBody };
  }

  const appVersion =
    typeof body.appVersion === 'string' && body.appVersion.trim()
      ? body.appVersion.trim().slice(0, 64)
      : 'unknown';
  const platform: Platform =
    body.platform === 'web' || body.platform === 'ios' || body.platform === 'android'
      ? body.platform
      : 'unknown';

  return {
    report: {
      deviceId,
      trigger,
      appVersion,
      platform,
      note,
      ocrError,
      billDiagnostics,
      image: imageResult.image,
    },
  };
}

function buildSummaryLines(report: ValidatedReport, maxNoteChars: number, maxErrorChars: number): string[] {
  const lines: string[] = [
    '<b>Splat Scan Issue Report</b>',
    `<b>Trigger:</b> ${escapeHtml(report.trigger)} | <b>App:</b> v${escapeHtml(report.appVersion)} (${escapeHtml(report.platform)})`,
  ];

  if (report.note) {
    lines.push(`<b>Note:</b> ${truncateEscaped(escapeHtml(report.note), maxNoteChars)}`);
  }

  if (report.trigger === 'ocr_error' && report.ocrError) {
    lines.push(`<b>OCR Error:</b> ${truncateEscaped(escapeHtml(report.ocrError), maxErrorChars)}`);
  }

  if (report.trigger === 'total_mismatch' && report.billDiagnostics) {
    const diag = report.billDiagnostics;
    const cur = escapeHtml(diag.currencySymbol);
    lines.push(
      `<b>Category:</b> ${escapeHtml(diag.category)} | <b>Currency:</b> ${cur || 'n/a'}`,
      `<b>Totals:</b> computed ${cur}${formatAmount(diag.computedTotal)} vs expected ${cur}${formatAmount(diag.expectedTotal)} (diff ${formatAmount(diag.diff)})`,
      `<b>Tip:</b> ${cur}${formatAmount(diag.tipAmount)} (${formatAmount(diag.tipInput)}${diag.tipType === 'percentage' ? '%' : ' flat'})`,
    );
  }

  return lines;
}

function buildBreakdownLines(diag: BillDiagnostics): string[] {
  const cur = escapeHtml(diag.currencySymbol);
  const lines: string[] = [`<b>Items (${diag.items.length}):</b>`];

  if (diag.items.length === 0) {
    lines.push('- (none)');
  } else {
    for (const item of diag.items) {
      lines.push(`- ${escapeHtml(item.name || '(unnamed)')} (x${item.quantity}): ${cur}${formatAmount(item.price)}`);
    }
  }

  lines.push(`<b>Adjustments (${diag.adjustments.length}):</b>`);
  if (diag.adjustments.length === 0) {
    lines.push('- (none)');
  } else {
    for (const adj of diag.adjustments) {
      const incl = adj.included ? ' (incl.)' : '';
      lines.push(`- ${escapeHtml(adj.name || '(unnamed)')}: ${cur}${formatAmount(adj.value)}${incl}`);
    }
  }

  return lines;
}

async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string,
  replyToMessageId?: number,
): Promise<void> {
  const body: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
  };
  if (typeof replyToMessageId === 'number') {
    body.reply_to_message_id = replyToMessageId;
  }

  const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Telegram sendMessage failed with status ${response.status}`);
  }
}

async function sendTelegramPhoto(
  botToken: string,
  chatId: string,
  image: ParsedImage,
  caption: string,
): Promise<number | undefined> {
  const formData = new FormData();
  formData.append('chat_id', chatId);
  formData.append('photo', new Blob([image.bytes], { type: image.mimeType }), image.filename);
  formData.append('caption', caption);
  formData.append('parse_mode', 'HTML');

  const response = await fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
    method: 'POST',
    body: formData,
    signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Telegram sendPhoto failed with status ${response.status}`);
  }

  const json = (await response.json().catch(() => null)) as { result?: { message_id?: number } } | null;
  return typeof json?.result?.message_id === 'number' ? json.result.message_id : undefined;
}

async function consumeRateLimit(
  kv: ReturnType<typeof getBillingRedis>,
  key: string,
  limit: number,
  ttlSeconds: number,
): Promise<{ allowed: boolean; incremented: boolean }> {
  const newCount = await kv.incr(key);
  await kv.expire(key, ttlSeconds, 'NX');
  if (newCount > limit) {
    return { allowed: false, incremented: true };
  }
  return { allowed: true, incremented: true };
}

async function releaseRateLimit(
  kv: ReturnType<typeof getBillingRedis>,
  key: string | null,
): Promise<void> {
  if (!key) return;
  try {
    await kv.decr(key);
  } catch {
    // Best-effort rollback only; never mask the primary response.
  }
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
  if (typeof rawBody.website === 'string' && rawBody.website.length > 0) {
    res.status(200).json({ ok: true });
    return;
  }

  const validation = validateBody(rawBody);
  if (validation.status || !validation.report) {
    res.status(validation.status ?? 400).json(validation.errorBody ?? { error: 'Invalid request payload' });
    return;
  }

  const report = validation.report;
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!botToken || !chatId) {
    res.status(503).json(UNAVAILABLE_ERROR);
    return;
  }

  let kv: ReturnType<typeof getBillingRedis>;
  try {
    kv = getBillingRedis();
  } catch {
    res.status(503).json(UNAVAILABLE_ERROR);
    return;
  }

  let consumedDevKey: string | null = null;
  let consumedIpKey: string | null = null;

  try {
    const devKey = billingKey(`reportbug:dev:${report.deviceId}`);
    const devLimit = await consumeRateLimit(kv, devKey, DEVICE_HOURLY_LIMIT, DEVICE_TTL_SECONDS);
    if (!devLimit.allowed) {
      res.status(429).json({
        error: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many issue reports sent recently. Please try again in an hour.',
      });
      return;
    }
    consumedDevKey = devKey;

    const ip = extractClientIp(req.headers);
    const today = new Date().toISOString().slice(0, 10);
    const ipKey = ip !== 'unknown' ? billingKey(`reportbug:ip:${ip}:${today}`) : null;
    if (ipKey) {
      const ipLimit = await consumeRateLimit(kv, ipKey, IP_DAILY_LIMIT, IP_TTL_SECONDS);
      if (!ipLimit.allowed) {
        await releaseRateLimit(kv, consumedDevKey);
        consumedDevKey = null;
        res.status(429).json({
          error: 'RATE_LIMIT_EXCEEDED',
          message: 'Daily report limit reached for this network. Please try again tomorrow.',
        });
        return;
      }
      consumedIpKey = ipKey;
    }

    if (report.image) {
      const captionLines = buildSummaryLines(report, MAX_NOTE_LENGTH, 400);
      const caption = joinLinesWithinLimit(captionLines, TELEGRAM_MAX_CAPTION_LENGTH);
      const messageId = await sendTelegramPhoto(botToken, chatId, report.image, caption);

      if (report.trigger === 'total_mismatch' && report.billDiagnostics) {
        const breakdownLines = [
          '<b>Bill Breakdown</b>',
          ...buildBreakdownLines(report.billDiagnostics),
        ];
        const detailsText = joinLinesWithinLimit(breakdownLines, TELEGRAM_MAX_MESSAGE_LENGTH);
        await sendTelegramMessage(botToken, chatId, detailsText, messageId);
      }
    } else {
      const lines = buildSummaryLines(report, 1000, 1000);
      if (report.trigger === 'total_mismatch' && report.billDiagnostics) {
        lines.push(...buildBreakdownLines(report.billDiagnostics));
      }
      const text = joinLinesWithinLimit(lines, TELEGRAM_MAX_MESSAGE_LENGTH);
      await sendTelegramMessage(botToken, chatId, text);
    }

    res.status(200).json({ ok: true });
  } catch {
    await releaseRateLimit(kv, consumedDevKey);
    await releaseRateLimit(kv, consumedIpKey);
    res.status(503).json(UNAVAILABLE_ERROR);
  }
}
