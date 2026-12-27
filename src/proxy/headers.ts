import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
} from "node:http";

// These describe one connection only, so a proxy must not pass them on
const HOP_BY_HOP = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

export function stripHopByHop(
  headers: IncomingHttpHeaders,
): OutgoingHttpHeaders {
  const result: OutgoingHttpHeaders = { ...headers };
  // The Connection header can name extra headers to drop
  const named = (headers.connection ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);

  for (const name of [...HOP_BY_HOP, ...named]) delete result[name];
  return result;
}

export function clientIpOf(req: IncomingMessage): string {
  return (req.socket.remoteAddress ?? "unknown").replace(/^::ffff:/, "");
}

export function buildUpstreamHeaders(
  req: IncomingMessage,
): OutgoingHttpHeaders {
  const headers = stripHopByHop(req.headers);

  // Never trust forwarding headers sent by the client
  for (const name of Object.keys(headers)) {
    if (
      name === "forwarded" ||
      name === "x-real-ip" ||
      name.startsWith("x-forwarded-")
    ) {
      delete headers[name];
    }
  }
  delete headers.expect; // Node already answered "100-continue"

  headers["x-forwarded-for"] = clientIpOf(req);
  headers["x-forwarded-proto"] = "http";
  if (req.headers.host) headers["x-forwarded-host"] = req.headers.host;

  // Keep a body of unknown length correctly framed
  if (req.headers["transfer-encoding"]) {
    delete headers["content-length"];
    headers["transfer-encoding"] = "chunked";
  }

  return headers;
}
