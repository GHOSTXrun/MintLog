import { endpoint, jsonBody } from "@/firstblock/server/http";
import { submitLaunch } from "@/firstblock/server/launch";

export const prerender = false;
export const POST = endpoint(async ({ request }) =>
  submitLaunch(await jsonBody(request)),
);
