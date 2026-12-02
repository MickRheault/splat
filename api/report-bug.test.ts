import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { data, mockGet, mockIncr, mockDecr, mockExpire } = vi.hoisted(() => ({
  data: new Map<string, number>(),
  mockGet: vi.fn(),
  mockIncr: vi.fn(),
  mockDecr: vi.fn(),
  mockExpire: vi.fn(),
}));

vi.mock('@upstash/redis', () => ({
  Redis: class {
    get = mockGet;
    incr = mockIncr;
    decr = mockDecr;
    expire = mockExpire;
  },
}));

import handler from './report-bug.js';

const createRes = () => ({
  setHeader: vi.fn(),
  status: vi.fn().mockReturnThis(),
  json: vi.fn(),
  end: vi.fn(),
});

const baseOcrErrorBody = () => ({
  deviceId: 'dev_secret_12345',
  trigger: 'ocr_error' as const,
  appVersion: '0.0.217',
  platform: 'web' as const,
  ocrError: 'OCR request timed out',
});

const baseTotalMismatchBody = () => ({
  deviceId: 'dev_secret_12345',
  trigger: 'total_mismatch' as const,
  appVersion: '0.0.217',
  platform: 'ios' as const,
  note: 'Missed a discount line',
  billDiagnostics: {
    category: 'food_drink',
    currencySymbol: '฿',
    items: [
      { name: 'Pad Thai', price: 120, quantity: 2 },
      { name: 'Thai Iced Tea', price: 60, quantity: 1 },
    ],
    adjustments: [
      { name: 'Service Charge 10%', value: 18, included: false },
      { name: 'VAT 7%', value: 13.86, included: true },
    ],
    tipInput: 10,
    tipType: 'percentage' as const,
    tipAmount: 18,
    computedTotal: 216,
    expectedTotal: 200,
    diff: 16,
  },
});

const makeDataUrl = (mime: string, byteLength: number) => {
  const bytes = Buffer.alloc(byteLength, 0x61);
  return `data:${mime};base64,${bytes.toString('base64')}`;
};

describe('POST /api/report-bug', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    data.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));

    vi.stubEnv('KV_REST_API_URL', 'http://localhost');
    vi.stubEnv('KV_REST_API_TOKEN', 'mock-token');
    vi.stubEnv('BILLING_ENV', 'production');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '123456:TEST_BOT_TOKEN');
    vi.stubEnv('TELEGRAM_CHAT_ID', '-100999888777');

    mockGet.mockImplementation(async (key: string) => data.get(key) ?? null);
    mockIncr.mockImplementation(async (key: string) => {
      const next = (data.get(key) ?? 0) + 1;
      data.set(key, next);
      return next;
    });
    mockDecr.mockImplementation(async (key: string) => {
      const next = Math.max(0, (data.get(key) ?? 0) - 1);
      data.set(key, next);
      return next;
    });
    mockExpire.mockResolvedValue(1);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  describe('CORS & HTTP methods', () => {
    test('handles OPTIONS preflight with 204 and CORS headers', async () => {
      const res = createRes();
      await handler({ method: 'OPTIONS', headers: {} }, res);

      expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Origin', '*');
      expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Methods', 'POST, OPTIONS');
      expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Headers', 'Content-Type');
      expect(res.status).toHaveBeenCalledWith(204);
      expect(res.end).toHaveBeenCalled();
    });

    test.each(['GET', 'PUT', 'DELETE', 'PATCH'])('rejects %s with 405', async (method) => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler({ method, headers: {} }, res);

      expect(res.status).toHaveBeenCalledWith(405);
      expect(res.json).toHaveBeenCalledWith({ error: 'Method Not Allowed' });
      expect(mockGet).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('Honeypot protection', () => {
    test('silently returns 200 { ok: true } with zero Redis or Telegram calls when website is non-empty', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '203.0.113.5' },
          body: { ...baseOcrErrorBody(), website: 'https://spam.example.com' },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ ok: true });
      expect(mockGet).not.toHaveBeenCalled();
      expect(mockIncr).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('Validation & size caps', () => {
    test.each([
      { deviceId: undefined },
      { deviceId: null },
      { deviceId: '' },
      { deviceId: '   ' },
      { deviceId: 123 },
      { deviceId: {} },
      { deviceId: [] },
    ])(
      'rejects invalid deviceId $deviceId with 400 before Redis or Telegram',
      async ({ deviceId }) => {
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        const res = createRes();

        await handler(
          {
            method: 'POST',
            headers: {},
            body: { ...baseOcrErrorBody(), deviceId },
          },
          res,
        );

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: expect.any(String) }));
        expect(mockGet).not.toHaveBeenCalled();
        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );

    test.each([undefined, null, '', 'general_bug', 'quota_exceeded', 42])(
      'rejects invalid trigger %j with 400',
      async (trigger) => {
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        const res = createRes();

        await handler(
          {
            method: 'POST',
            headers: {},
            body: { ...baseOcrErrorBody(), trigger },
          },
          res,
        );

        expect(res.status).toHaveBeenCalledWith(400);
        expect(mockGet).not.toHaveBeenCalled();
        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );

    test('rejects note exceeding 500 characters with 400', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler(
        {
          method: 'POST',
          headers: {},
          body: { ...baseOcrErrorBody(), note: 'a'.repeat(501) },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockGet).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test('rejects non-string note with 400', async () => {
      const res = createRes();
      await handler(
        {
          method: 'POST',
          headers: {},
          body: { ...baseOcrErrorBody(), note: 12345 },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
    });

    test('rejects billDiagnostics with more than 100 items with 400', async () => {
      const body = baseTotalMismatchBody();
      body.billDiagnostics.items = Array.from({ length: 101 }, (_, i) => ({
        name: `Item ${i}`,
        price: 10,
        quantity: 1,
      }));
      const res = createRes();

      await handler({ method: 'POST', headers: {}, body }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockGet).not.toHaveBeenCalled();
    });

    test('rejects billDiagnostics with more than 30 adjustments with 400', async () => {
      const body = baseTotalMismatchBody();
      body.billDiagnostics.adjustments = Array.from({ length: 31 }, (_, i) => ({
        name: `Fee ${i}`,
        value: 1,
        included: false,
      }));
      const res = createRes();

      await handler({ method: 'POST', headers: {}, body }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockGet).not.toHaveBeenCalled();
    });

    test.each([
      'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      'data:text/plain;base64,aGVsbG8=',
      'not-a-data-url',
      'data:image/jpeg;base64,!!!not-base64!!!',
      'data:image/png;base64,',
    ])('rejects unsupported MIME or malformed base64 image %j with 400', async (image) => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler(
        {
          method: 'POST',
          headers: {},
          body: { ...baseOcrErrorBody(), image },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockGet).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test('rejects image exceeding 350 KB with 413 IMAGE_TOO_LARGE', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler(
        {
          method: 'POST',
          headers: {},
          body: {
            ...baseOcrErrorBody(),
            image: makeDataUrl('image/jpeg', 350 * 1024 + 1),
          },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(413);
      expect(res.json).toHaveBeenCalledWith({
        error: 'IMAGE_TOO_LARGE',
        message: 'Attached photo exceeds the 350 KB limit.',
      });
      expect(mockGet).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test.each(['image/jpeg', 'image/png', 'image/webp'])(
      'accepts valid %s image at exact 350 KB limit',
      async (mime) => {
        const fetchSpy = vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), { status: 200 }),
        );
        vi.stubGlobal('fetch', fetchSpy);
        const res = createRes();

        await handler(
          {
            method: 'POST',
            headers: { 'x-forwarded-for': '198.51.100.10' },
            body: {
              ...baseOcrErrorBody(),
              image: makeDataUrl(mime, 350 * 1024),
            },
          },
          res,
        );

        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith({ ok: true });
      },
    );
  });

  describe('Rate limiting (Upstash Redis)', () => {
    test('enforces 3 reports/hour per deviceId with 3600s TTL and returns 429 on 4th attempt', async () => {
      const fetchSpy = vi.fn().mockImplementation(async () =>
        new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      for (let i = 0; i < 3; i++) {
        const res = createRes();
        await handler(
          {
            method: 'POST',
            headers: { 'x-forwarded-for': `198.51.100.${i + 1}` },
            body: baseOcrErrorBody(),
          },
          res,
        );
        expect(res.status).toHaveBeenCalledWith(200);
      }

      expect(mockExpire).toHaveBeenCalledWith('reportbug:dev:dev_secret_12345', 3600, 'NX');

      const fourthRes = createRes();
      await handler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '198.51.100.99' },
          body: baseOcrErrorBody(),
        },
        fourthRes,
      );

      expect(fourthRes.status).toHaveBeenCalledWith(429);
      expect(fourthRes.json).toHaveBeenCalledWith({
        error: 'RATE_LIMIT_EXCEEDED',
        message: expect.any(String),
      });
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    test('enforces 10 reports/day per IP with 86400s TTL and returns 429 on 11th attempt', async () => {
      const fetchSpy = vi.fn().mockImplementation(async () =>
        new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      data.set('reportbug:ip:203.0.113.77:2026-12-02', 9);

      const tenthRes = createRes();
      await handler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '203.0.113.77, 10.0.0.1' },
          body: { ...baseOcrErrorBody(), deviceId: 'dev_10' },
        },
        tenthRes,
      );
      expect(tenthRes.status).toHaveBeenCalledWith(200);

      const eleventhRes = createRes();
      await handler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '203.0.113.77, 10.0.0.1' },
          body: { ...baseOcrErrorBody(), deviceId: 'dev_11' },
        },
        eleventhRes,
      );

      expect(eleventhRes.status).toHaveBeenCalledWith(429);
      expect(eleventhRes.json).toHaveBeenCalledWith({
        error: 'RATE_LIMIT_EXCEEDED',
        message: expect.any(String),
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    test('sets 86400s TTL on first IP hit', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler(
        {
          method: 'POST',
          headers: { 'x-real-ip': '192.0.2.55' },
          body: baseOcrErrorBody(),
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockExpire).toHaveBeenCalledWith('reportbug:ip:192.0.2.55:2026-12-02', 86400, 'NX');
    });
  });

  describe('Fail-closed behavior (503)', () => {
    test('returns 503 when Upstash Redis is unconfigured', async () => {
      vi.stubEnv('KV_REST_API_URL', '');
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler({ method: 'POST', headers: {}, body: baseOcrErrorBody() }, res);

      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        error: 'REPORT_UNAVAILABLE',
        message: 'Could not send report right now. Please try again later.',
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test('returns 503 when Upstash Redis throws', async () => {
      mockIncr.mockRejectedValue(new Error('Redis connection refused'));
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler({ method: 'POST', headers: {}, body: baseOcrErrorBody() }, res);

      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        error: 'REPORT_UNAVAILABLE',
        message: 'Could not send report right now. Please try again later.',
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test.each(['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'])(
      'returns 503 when %s is missing without calling Telegram',
      async (envVar) => {
        vi.stubEnv(envVar, '');
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        const res = createRes();

        await handler({ method: 'POST', headers: {}, body: baseOcrErrorBody() }, res);

        expect(res.status).toHaveBeenCalledWith(503);
        expect(res.json).toHaveBeenCalledWith({
          error: 'REPORT_UNAVAILABLE',
          message: 'Could not send report right now. Please try again later.',
        });
        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );

    test('returns 503 when Telegram returns a non-OK HTTP status', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(new Response('Unauthorized', { status: 401 }));
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler({ method: 'POST', headers: {}, body: baseOcrErrorBody() }, res);

      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        error: 'REPORT_UNAVAILABLE',
        message: 'Could not send report right now. Please try again later.',
      });
    });

    test('returns 503 when Telegram fetch throws a network/timeout error', async () => {
      const fetchSpy = vi.fn().mockRejectedValue(new Error('TimeoutError'));
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler({ method: 'POST', headers: {}, body: baseOcrErrorBody() }, res);

      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        error: 'REPORT_UNAVAILABLE',
        message: 'Could not send report right now. Please try again later.',
      });
    });
  });

  describe('Telegram delivery & formatting', () => {
    test('sends a single sendMessage with HTML parse_mode and AbortSignal for text-only ocr_error', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: { message_id: 101 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '203.0.113.10' },
          body: {
            ...baseOcrErrorBody(),
            note: 'Failed twice on a clean cafe bill',
          },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ ok: true });
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      const [url, init] = fetchSpy.mock.calls[0]!;
      expect(url).toBe('https://api.telegram.org/bot123456:TEST_BOT_TOKEN/sendMessage');
      expect(init.method).toBe('POST');
      expect(init.signal).toBeInstanceOf(AbortSignal);

      const payload = JSON.parse(init.body as string);
      expect(payload.chat_id).toBe('-100999888777');
      expect(payload.parse_mode).toBe('HTML');
      expect(payload.text).toContain('ocr_error');
      expect(payload.text).toContain('0.0.217');
      expect(payload.text).toContain('web');
      expect(payload.text).toContain('OCR request timed out');
      expect(payload.text).toContain('Failed twice on a clean cafe bill');
      expect(payload.text.length).toBeLessThanOrEqual(4096);
    });

    test('sends a single sendMessage containing Bill diagnostics for text-only total_mismatch and truncates safely below 4096 chars', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: { message_id: 102 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      const body = baseTotalMismatchBody();
      body.billDiagnostics.items = Array.from({ length: 100 }, (_, i) => ({
        name: `Very Long Dish Name Number ${i + 1} With Extra Description And Sides`,
        price: 123.45,
        quantity: 2,
      }));
      const res = createRes();

      await handler({ method: 'POST', headers: {}, body }, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      const [url, init] = fetchSpy.mock.calls[0]!;
      expect(url).toBe('https://api.telegram.org/bot123456:TEST_BOT_TOKEN/sendMessage');
      const payload = JSON.parse(init.body as string);
      expect(payload.parse_mode).toBe('HTML');
      expect(payload.text).toContain('food_drink');
      expect(payload.text).toContain('฿');
      expect(payload.text).toContain('216');
      expect(payload.text).toContain('200');
      expect(payload.text).toContain('Very Long Dish Name Number 1');
      expect(payload.text.length).toBeLessThanOrEqual(4096);
    });

    test('sends sendPhoto (caption <= 1024) + threaded sendMessage (reply_to_message_id) when photo and billDiagnostics are provided', async () => {
      const fetchSpy = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: true, result: { message_id: 777 } }), { status: 200 }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: true, result: { message_id: 778 } }), { status: 200 }),
        );
      vi.stubGlobal('fetch', fetchSpy);

      const body = {
        ...baseTotalMismatchBody(),
        note: 'Long note '.repeat(45),
        image: makeDataUrl('image/jpeg', 1024),
      };
      const res = createRes();

      await handler({ method: 'POST', headers: {}, body }, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ ok: true });
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      const [photoUrl, photoInit] = fetchSpy.mock.calls[0]!;
      expect(photoUrl).toBe('https://api.telegram.org/bot123456:TEST_BOT_TOKEN/sendPhoto');
      expect(photoInit.method).toBe('POST');
      expect(photoInit.signal).toBeInstanceOf(AbortSignal);
      expect(photoInit.body).toBeInstanceOf(FormData);

      const formData = photoInit.body as FormData;
      expect(formData.get('chat_id')).toBe('-100999888777');
      expect(formData.get('parse_mode')).toBe('HTML');
      const caption = formData.get('caption') as string;
      expect(caption.length).toBeLessThanOrEqual(1024);
      expect(caption).toContain('total_mismatch');
      const photoBlob = formData.get('photo') as File;
      expect(photoBlob).toBeInstanceOf(Blob);
      expect(photoBlob.size).toBe(1024);

      const [detailsUrl, detailsInit] = fetchSpy.mock.calls[1]!;
      expect(detailsUrl).toBe('https://api.telegram.org/bot123456:TEST_BOT_TOKEN/sendMessage');
      const detailsPayload = JSON.parse(detailsInit.body as string);
      expect(detailsPayload.chat_id).toBe('-100999888777');
      expect(detailsPayload.reply_to_message_id).toBe(777);
      expect(detailsPayload.parse_mode).toBe('HTML');
      expect(detailsPayload.text).toContain('Pad Thai');
      expect(detailsPayload.text).toContain('Service Charge 10%');
      expect(detailsPayload.text).toContain('VAT 7%');
      expect(detailsPayload.text.length).toBeLessThanOrEqual(4096);
    });

    test('sends only sendPhoto (no empty follow-up sendMessage) when photo is attached to ocr_error without billDiagnostics', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: { message_id: 888 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      const res = createRes();
      await handler(
        {
          method: 'POST',
          headers: {},
          body: {
            ...baseOcrErrorBody(),
            image: makeDataUrl('image/png', 512),
          },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0]![0]).toBe('https://api.telegram.org/bot123456:TEST_BOT_TOKEN/sendPhoto');
    });

    test('returns 503 if follow-up threaded sendMessage fails after sendPhoto', async () => {
      const fetchSpy = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: true, result: { message_id: 777 } }), { status: 200 }),
        )
        .mockResolvedValueOnce(new Response('Bad Request', { status: 400 }));
      vi.stubGlobal('fetch', fetchSpy);

      const res = createRes();
      await handler(
        {
          method: 'POST',
          headers: {},
          body: {
            ...baseTotalMismatchBody(),
            image: makeDataUrl('image/webp', 512),
          },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        error: 'REPORT_UNAVAILABLE',
        message: 'Could not send report right now. Please try again later.',
      });
    });
  });

  describe('Security & Privacy stripping', () => {
    test('escapes HTML entities in user note, ocrError, and item/adjustment names', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: { message_id: 500 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      const body = baseTotalMismatchBody();
      body.note = '<script>alert("xss")</script> & <b>bold</b>';
      body.billDiagnostics.items[0]!.name = 'Fish & Chips <Large>';
      body.billDiagnostics.adjustments[0]!.name = 'Tax <7%> & Fee';

      const res = createRes();
      await handler({ method: 'POST', headers: {}, body }, res);

      expect(res.status).toHaveBeenCalledWith(200);
      const payload = JSON.parse(fetchSpy.mock.calls[0]![1].body as string);
      expect(payload.text).not.toContain('<script>');
      expect(payload.text).toContain('&lt;script&gt;alert("xss")&lt;/script&gt; &amp; &lt;b&gt;bold&lt;/b&gt;');
      expect(payload.text).toContain('Fish &amp; Chips &lt;Large&gt;');
      expect(payload.text).toContain('Tax &lt;7%&gt; &amp; Fee');
    });

    test('strips raw deviceId, client IP, participants, allocations, and unknown fields from Telegram output', async () => {
      const fetchSpy = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: true, result: { message_id: 901 } }), { status: 200 }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: true, result: { message_id: 902 } }), { status: 200 }),
        );
      vi.stubGlobal('fetch', fetchSpy);

      const maliciousBody = {
        ...baseTotalMismatchBody(),
        deviceId: 'SECRET_DEVICE_ID_999',
        participants: [{ id: 'p1', name: 'Alice SecretName' }, { id: 'p2', name: 'Bob PrivateName' }],
        allocations: { item1: ['Alice SecretName'] },
        billName: 'Secret Birthday Dinner',
        image: makeDataUrl('image/jpeg', 256),
        billDiagnostics: {
          ...baseTotalMismatchBody().billDiagnostics,
          participants: ['Alice SecretName'],
          items: [
            {
              name: 'Noodles',
              price: 100,
              quantity: 1,
              assignedTo: ['Alice SecretName'],
              assignedQuantities: { p1: 1 },
            },
          ],
          adjustments: [
            {
              name: 'Tax',
              value: 7,
              included: false,
              secretExtra: 'LEAKED_ADJUSTMENT_FIELD',
            },
          ],
        },
      };

      const res = createRes();
      await handler(
        {
          method: 'POST',
          headers: {
            'x-forwarded-for': '203.0.113.250',
            'x-real-ip': '203.0.113.250',
          },
          body: maliciousBody,
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      const caption = (fetchSpy.mock.calls[0]![1].body as FormData).get('caption') as string;
      const detailsText = JSON.parse(fetchSpy.mock.calls[1]![1].body as string).text as string;
      const combined = `${caption}\n${detailsText}`;

      expect(combined).not.toContain('SECRET_DEVICE_ID_999');
      expect(combined).not.toContain('203.0.113.250');
      expect(combined).not.toContain('Alice SecretName');
      expect(combined).not.toContain('Bob PrivateName');
      expect(combined).not.toContain('Secret Birthday Dinner');
      expect(combined).not.toContain('LEAKED_ADJUSTMENT_FIELD');
      expect(combined).not.toContain('assignedTo');
      expect(combined).not.toContain('assignedQuantities');
    });

    test('keeps photo caption <= 1024 chars and valid HTML entities even with 500 angle brackets in note', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: { message_id: 950 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      const res = createRes();
      await handler(
        {
          method: 'POST',
          headers: {},
          body: {
            ...baseOcrErrorBody(),
            note: '<'.repeat(500),
            image: makeDataUrl('image/jpeg', 256),
          },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      const caption = (fetchSpy.mock.calls[0]![1].body as FormData).get('caption') as string;
      expect(caption.length).toBeLessThanOrEqual(1024);
      expect(caption).not.toMatch(/&[^;]*$/);
    });

    test('namespaces Redis rate limit keys via billingKey in local test environment', async () => {
      vi.stubEnv('BILLING_ENV', 'local');
      vi.stubEnv('VERCEL_ENV', '');
      vi.stubEnv('BILLING_TEST_NAMESPACE', 'qa');
      vi.stubEnv('BILLING_TEST_KV_REST_API_URL', 'http://test-redis');
      vi.stubEnv('BILLING_TEST_KV_REST_API_TOKEN', 'test-token');

      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: { message_id: 951 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      const res = createRes();
      await handler(
        {
          method: 'POST',
          headers: { 'x-real-ip': '192.0.2.88' },
          body: baseOcrErrorBody(),
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockIncr).toHaveBeenCalledWith('billing-test:qa:reportbug:dev:dev_secret_12345');
      expect(mockIncr).toHaveBeenCalledWith('billing-test:qa:reportbug:ip:192.0.2.88:2026-12-02');
    });

    test('rejects prototype-property MIME names such as toString and constructor with 400', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      for (const badMime of ['toString', 'constructor', '__proto__', 'valueOf']) {
        const res = createRes();
        await handler(
          {
            method: 'POST',
            headers: {},
            body: { ...baseOcrErrorBody(), image: makeDataUrl(badMime, 32) },
          },
          res,
        );
        expect(res.status).toHaveBeenCalledWith(400);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test('rejects oversized deviceId (> 128 chars) with 400', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const res = createRes();

      await handler(
        {
          method: 'POST',
          headers: {},
          body: { ...baseOcrErrorBody(), deviceId: 'd'.repeat(129) },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockIncr).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    test('blocks concurrent burst past 3 reports/hour atomically without TOCTOU bypass', async () => {
      const fetchSpy = vi.fn().mockImplementation(async () =>
        new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) => {
          const res = createRes();
          return handler(
            {
              method: 'POST',
              headers: { 'x-forwarded-for': `198.51.100.${i + 1}` },
              body: baseOcrErrorBody(),
            },
            res,
          ).then(() => res.status.mock.calls[0]?.[0]);
        }),
      );

      expect(results.filter((s) => s === 200)).toHaveLength(3);
      expect(results.filter((s) => s === 429)).toHaveLength(2);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(data.get('reportbug:dev:dev_secret_12345')).toBe(3);
    });

    test('does not burn Redis rate-limit quota when Telegram env vars are missing or Telegram returns 503', async () => {
      vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
      const missingRes = createRes();
      await handler({ method: 'POST', headers: { 'x-real-ip': '192.0.2.99' }, body: baseOcrErrorBody() }, missingRes);
      expect(missingRes.status).toHaveBeenCalledWith(503);
      expect(mockIncr).not.toHaveBeenCalled();

      vi.stubEnv('TELEGRAM_BOT_TOKEN', '123456:TEST_BOT_TOKEN');
      const fetchSpy = vi.fn().mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }));
      vi.stubGlobal('fetch', fetchSpy);

      const failedRes = createRes();
      await handler({ method: 'POST', headers: { 'x-real-ip': '192.0.2.99' }, body: baseOcrErrorBody() }, failedRes);
      expect(failedRes.status).toHaveBeenCalledWith(503);
      expect(data.get('reportbug:dev:dev_secret_12345')).toBe(0);
      expect(data.get('reportbug:ip:192.0.2.99:2026-12-02')).toBe(0);
    });

    test('preserves valid 450-char user note in full inside photo caption', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: { message_id: 952 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      const note450 = 'A'.repeat(450);
      const res = createRes();
      await handler(
        {
          method: 'POST',
          headers: {},
          body: {
            ...baseOcrErrorBody(),
            note: note450,
            image: makeDataUrl('image/jpeg', 256),
          },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      const caption = (fetchSpy.mock.calls[0]![1].body as FormData).get('caption') as string;
      expect(caption).toContain(note450);
      expect(caption.length).toBeLessThanOrEqual(1024);
    });

    test('ignores billDiagnostics on ocr_error trigger and sends no threaded breakdown reply', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: { message_id: 953 } }), { status: 200 }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      const res = createRes();
      await handler(
        {
          method: 'POST',
          headers: {},
          body: {
            ...baseOcrErrorBody(),
            billDiagnostics: baseTotalMismatchBody().billDiagnostics,
            image: makeDataUrl('image/jpeg', 128),
          },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const caption = (fetchSpy.mock.calls[0]![1].body as FormData).get('caption') as string;
      expect(caption).not.toContain('Pad Thai');
      expect(caption).not.toContain('Category:');
    });
  });
});
