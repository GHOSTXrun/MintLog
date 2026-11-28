import { endpoint } from "@/firstblock/server/http";
import { checkLaunch } from "@/firstblock/server/launch";

export const prerender = false;
export const GET = endpoint(({ url }) =>
  checkLaunch(url.searchParams.get("mint") ?? ""),
);
