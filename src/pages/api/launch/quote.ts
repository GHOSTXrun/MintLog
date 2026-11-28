import { endpoint } from "@/firstblock/server/http";
import { quoteLaunch } from "@/firstblock/server/launch";

export const prerender = false;
export const POST = endpoint(({ request, clientAddress }) =>
  quoteLaunch(request, clientAddress),
);
