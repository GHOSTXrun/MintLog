import type { APIRoute, APIContext } from "astro";

export class AppError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function endpoint(
  handler: (context: APIContext) => Promise<unknown>,
): APIRoute {
  return async (context) => {
    try {
      if (context.request.method === "POST") {
        const origin = context.request.headers.get("origin");
        if (origin && origin !== context.url.origin)
          throw new AppError(403, "Open FIRSTBLOCK directly to use this form.");
        if (context.request.headers.get("sec-fetch-site") === "cross-site")
          throw new AppError(403, "This request is cross-site.");
      }
      return Response.json(await handler(context), {
        headers: { "Cache-Control": "no-store" },
      });
    } catch (error) {
      if (error instanceof AppError) {
        return Response.json(
          { error: error.message },
          { status: error.status, headers: { "Cache-Control": "no-store" } },
        );
      }
      // Remote provider exceptions can contain the configured URL or its credentials.
      console.error(
        "FIRSTBLOCK API error",
        context.url.pathname,
        error instanceof Error ? error.name : "unknown",
      );
      return Response.json(
        {
          error:
            "The service could not complete this request. Try again shortly.",
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
  };
}

export async function body(request: Request, maxBytes: number) {
  const type = request.headers.get("content-type") ?? "";
  const length = request.headers.get("content-length");
  if (length && Number(length) > maxBytes)
    throw new AppError(413, "This upload exceeds the size limit.");
  const reader = request.body?.getReader();
  if (!reader) throw new AppError(400, "The request body is empty.");
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new AppError(413, "This upload exceeds the size limit.");
      }
      chunks.push(Buffer.from(part.value));
    }
  } finally {
    reader.releaseLock();
  }
  return new Response(new Uint8Array(Buffer.concat(chunks, bytes)), {
    headers: { "content-type": type },
  });
}

export async function jsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    throw new AppError(415, "Use an application/json request.");
  const data = await (await body(request, 8_192)).json().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new AppError(400, "Invalid JSON request.");
  return data;
}
