import { billingKey, getBillingRedis, getPass, scanLimit, RETRY_ERROR } from '../server/billing.js';
import { OCR_EXTRACTION_PROMPT } from '../server/ocrPrompt.js';

export const config = {
  maxDuration: 45,
};

function getWeekKey(deviceId: string) {
  const d = new Date();
  const oneJan = new Date(d.getFullYear(), 0, 1);
  const numberOfDays = Math.floor((d.getTime() - oneJan.getTime()) / (24 * 60 * 60 * 1000));
  const weekNumber = Math.ceil((numberOfDays + oneJan.getDay() + 1) / 7);
  return billingKey(`usage:${deviceId}:${d.getFullYear()}-W${weekNumber}`);
}

export default async function handler(req: any, res: any) {
  // Handle CORS preflight options
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  // Only allow POST
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  let checkingBilling = true;
  try {
    const { image, deviceId } = req.body ?? {};
    if (typeof deviceId !== 'string' || !deviceId.trim()) {
      res.status(400).json({ error: 'Missing or invalid deviceId' });
      return;
    }
    if (!image) {
      res.status(400).json({ error: 'Missing image data' });
      return;
    }

    // Billing must be available before any provider request.
    const kv = getBillingRedis();
    const { passType } = await getPass(kv, deviceId);
    {
      // A. Rate Limiting: Max 4 scans per 60 seconds per device ID
      const rateLimitKey = billingKey(`ratelimit:${deviceId}`);
      const rateLimitCount = (await kv.get<number>(rateLimitKey)) || 0;
      if (rateLimitCount >= 4) {
        res.status(429).json({ 
          error: 'RATE_LIMIT_EXCEEDED', 
          message: 'Rate limit reached (max 4 scans per minute). Please wait a moment.' 
        });
        return;
      }

      // Only the server-verified pass can authorize paid usage.

      if (!passType) {
        // IP-based Rate Limiting for Free Scans: Max 20 scans per day per IP (default)
        const ipDailyLimit = scanLimit('IP_DAILY_FREE_SCANS_LIMIT', 20);
        const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.headers['x-real-ip'] || 'unknown';
        if (ip !== 'unknown') {
          const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
          const ipKey = billingKey(`ipfree:${ip}:${today}`);
          const ipScans = (await kv.get<number>(ipKey)) || 0;
          if (ipScans >= ipDailyLimit) {
            res.status(403).json({
              error: 'LIMIT_EXCEEDED',
              message: `Daily limit of ${ipDailyLimit} free scans reached for this network. Please try again tomorrow!`
            });
            return;
          }
          // Increment IP scan count
          await kv.incr(ipKey);
          await kv.expire(ipKey, 24 * 60 * 60); // 24 hours expiry
        }

        // No active pass. Check monthly free scan limit
        const freeScansLimit = scanLimit('FREE_SCANS_LIMIT', 3);
        const currentMonth = new Date().toISOString().slice(0, 7); // e.g. "2026-06"
        const freeScansKey = billingKey(`free:${deviceId}:${currentMonth}`);
        const freeScansUsed = (await kv.get<number>(freeScansKey)) || 0;

        if (freeScansUsed >= freeScansLimit) {
          res.status(403).json({ 
            error: 'LIMIT_EXCEEDED', 
            message: `You have reached your ${freeScansLimit} free scans for this month.` 
          });
          return;
        }

        // Increment rate limit count immediately (4 per 60 seconds) to prevent flood abuse
        await kv.incr(rateLimitKey);
        await kv.expire(rateLimitKey, 60);
      } else {
        // Active pass exists! Enforce weekly fair-use limit of 50 scans
        const weekKey = getWeekKey(deviceId);
        const scansThisWeek = (await kv.get<number>(weekKey)) || 0;

        if (scansThisWeek >= 50) {
          res.status(403).json({ 
            error: 'LIMIT_EXCEEDED', 
            message: 'Fair Use limit of 50 scans per week reached. Please wait until next week!' 
          });
          return;
        }

        // Increment rate limit count (4 per 60 seconds)
        await kv.incr(rateLimitKey);
        await kv.expire(rateLimitKey, 60);
      }
    }

    checkingBilling = false;
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(500).json({ error: 'Gemini API key is not configured on Vercel backend' });
      return;
    }

    const match = image.match(/^data:(image\/[a-zA-Z+]+);base64,(.+)$/);
    if (!match) {
      res.status(400).json({ error: 'Invalid image format. Expected base64 data URL.' });
      return;
    }
    
    const mimeType = match[1];
    const base64Data = match[2];

    const geminiPayload = {
      contents: [
        {
          parts: [
            {
              text: OCR_EXTRACTION_PROMPT
            },
            {
              inlineData: {
                mimeType: mimeType,
                data: base64Data
              }
            }
          ]
        }
      ],
      generationConfig: {
        responseMimeType: 'application/json'
      }
    };

    const primaryModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    const fallbackModel = 'gemini-3.8-flash';

    const callGemini = async (model: string) => {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      return fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(geminiPayload)
      });
    };

    let response = await callGemini(primaryModel);
    if (response.status === 503) {
      console.warn(`Primary model ${primaryModel} returned 503 (high demand), retrying with ${fallbackModel}...`);
      response = await callGemini(fallbackModel);
    }

    if (!response.ok) {
      const errorText = await response.text();
      res.status(response.status).json({ error: `Gemini API returned status ${response.status}: ${errorText}` });
      return;
    }

    const result = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };

    // Verify valid response content from Gemini before deducting user quota
    const parsedText = result.candidates?.[0]?.content?.parts?.[0]?.text;
    let parsedJson: any = null;
    if (parsedText) {
      try {
        parsedJson = JSON.parse(parsedText);
      } catch (e) {
        // Non-JSON response
      }
    }

    // Only increment user scan usage if parsing succeeded without an explicit error payload
    if (parsedJson && !parsedJson.error) {
      checkingBilling = true;

      if (!passType) {
        // Increment IP scan count
        const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.headers['x-real-ip'] || 'unknown';
        if (ip !== 'unknown') {
          const today = new Date().toISOString().slice(0, 10);
          const ipKey = billingKey(`ipfree:${ip}:${today}`);
          await kv.incr(ipKey);
          await kv.expire(ipKey, 24 * 60 * 60);
        }

        // Increment free scan count
        const currentMonth = new Date().toISOString().slice(0, 7);
        const freeScansKey = billingKey(`free:${deviceId}:${currentMonth}`);
        await kv.incr(freeScansKey);
        await kv.expire(freeScansKey, 35 * 24 * 60 * 60);
      } else {
        // Increment weekly usage count for active pass
        const weekKey = getWeekKey(deviceId);
        await kv.incr(weekKey);
        await kv.expire(weekKey, 8 * 24 * 60 * 60);
      }
    }

    res.status(200).json(result);
  } catch {
    if (checkingBilling) res.status(503).json(RETRY_ERROR);
    else res.status(500).json({ error: 'OCR failed. Please retry.' });
  }
}
