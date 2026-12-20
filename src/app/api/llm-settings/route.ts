import { getEnvLlmSettings } from "@/lib/llm-config";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ environment: getEnvLlmSettings() }, {
    headers: { "Cache-Control": "no-store" },
  });
}
