// Endpoints refused over MQTT RPC (REQUIREMENTS §9.10): sign-in, uploads, the SSE stream. Paths are
// relative to /api/v1 and already decoded.
export const HTTP_ONLY = [/^\/auth\//, /^\/events\/[^/]+\/media$/, /^\/media-files\//, /^\/push\/subscriptions\/rotate$/, /^\/sync\/stream$/]
