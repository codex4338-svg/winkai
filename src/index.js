// WinkAI Worker for Cloudflare.
// Serves the site from /public and handles POST /api/reply.
// Receives a message and tone, calls Gemini, saves to Supabase, returns three replies.

const TONES = ["Playful", "Confident", "Sweet", "Witty"];
const MAX_LENGTH = 500;

// Check this model name on Google's model list before launch, since names change.
const GEMINI_MODEL = "gemini-3.5-flash-lite";

const SYSTEM_PROMPT = `You help people write flirty, friendly replies to messages they've received from someone they're interested in. Write 3 short replies (1 to 2 sentences each) that match the requested tone. Keep them respectful, playful, and never pushy, sexual, or manipulative. If the message suggests discomfort, a "no," or the other person isn't interested, say so kindly and suggest a respectful reply instead. Return the replies as a numbered list with nothing else.`;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function handleReply(request, env) {
  if (request.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  // 1. Validate input
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid request." }, 400);
  }

  const message = String(body.message || "").trim();
  const tone = String(body.tone || "");

  if (!message || message.length > MAX_LENGTH) {
    return json({ error: `Message must be 1 to ${MAX_LENGTH} characters.` }, 400);
  }
  if (!TONES.includes(tone)) {
    return json({ error: "Please pick a valid tone." }, 400);
  }

  // 2. Ask Gemini for replies
  let aiResponse;
  try {
    aiResponse = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "x-goog-api-key": env.GEMINI_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [
            {
              role: "user",
              parts: [
                { text: `Message received: ${message}\nTone: ${tone}\nWrite 3 reply options.` },
              ],
            },
          ],
          generationConfig: { maxOutputTokens: 400, temperature: 0.9 },
        }),
      }
    );
  } catch {
    return json({ error: "Couldn't reach the AI. Please try again." }, 502);
  }

  if (!aiResponse.ok) {
    return json({ error: "The AI is busy right now. Please try again in a moment." }, 502);
  }

  const data = await aiResponse.json();
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";

  // Turn the numbered list into an array of three replies
  const replies = text
    .split("\n")
    .map((line) => line.replace(/^\s*\d+[.)]\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 3);

  if (replies.length < 3) {
    return json({ error: "Couldn't create three replies. Please try again." }, 502);
  }

  // 3. DEBUG: save to Supabase and show any error on the page
  let saveRes;
  try {
    saveRes = await fetch(`${env.SUPABASE_URL}/rest/v1/replies`, {
      method: "POST",
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        incoming_message: message,
        tone,
        reply_1: replies[0],
        reply_2: replies[1],
        reply_3: replies[2],
      }),
    });
  } catch (err) {
    return json({ error: `DEBUG Supabase request failed: ${String(err.message || err)}` }, 502);
  }
  if (!saveRes.ok) {
    const detail = await saveRes.text();
    return json({ error: `DEBUG Supabase ${saveRes.status}: ${detail.slice(0, 400)}` }, 502);
  }

  // 4. Return replies to the site
  return json({ replies });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/reply") {
      return handleReply(request, env);
    }

    // Everything else is the static site
    return env.ASSETS.fetch(request);
  },
};
