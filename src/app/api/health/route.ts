export const dynamic = 'force-dynamic';
export function GET() {
  return Response.json(
    {
      status: 'ok',
      aiConfigured: Boolean(
        process.env.GEMINI_API_KEY ||
        process.env.GOOGLE_GENAI_API_KEY ||
        process.env.GOOGLE_API_KEY
      ),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
