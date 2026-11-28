import { endpoint, jsonBody } from "@/firstblock/server/http";
import { prepareLaunch } from "@/firstblock/server/launch";

export const prerender = false;
export const POST = endpoint(async ({ request }) =>
  prepareLaunch(await jsonBody(request)),
);
