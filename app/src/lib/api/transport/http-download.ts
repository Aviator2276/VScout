// Binary downloads over HTTP (the server admin's team export). Like media, they skip the API
// client, which reads JSON or text bodies; the caller passes its own Authorization header.
import { buildUrl } from "./http-transport"

export async function downloadFile(
  baseUrl: string,
  path: string,
  headers: Record<string, string>,
  fallbackName: string
): Promise<{ blob: Blob; name: string }> {
  const res = await fetch(buildUrl(baseUrl, path), {
    headers,
    credentials: "omit",
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const name =
    /filename="([^"]+)"/.exec(
      res.headers.get("content-disposition") ?? ""
    )?.[1] ?? fallbackName
  return { blob: await res.blob(), name }
}
