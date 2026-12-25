import { networkUrl, onAndroid } from "./android";

/** The address to fetch, as this host allows it to be fetched. */
export function requestUrl(url: string): string {
  if (onAndroid()) return networkUrl(url);
  if (window.location.protocol !== "https:") return url;
  const request = new URL(url);
  if (request.protocol === "http:") request.protocol = "https:";
  return request.toString();
}
