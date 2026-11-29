import { randomBytes } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";

export function proxy(request:NextRequest) {
  const nonce=randomBytes(18).toString("base64");
  const dev=process.env.NODE_ENV==="development";
  const configuredMedia=process.env.SUPABASE_URL ? new URL(process.env.SUPABASE_URL).origin : "";
  const csp=[
    "default-src 'self'","base-uri 'none'","frame-ancestors 'none'","form-action 'self'","object-src 'none'",
    "img-src 'self' data:","font-src 'self'","style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'nonce-"+nonce+"' 'strict-dynamic'"+(dev?" 'unsafe-eval'":""),
    "connect-src 'self'"+(dev?" ws://localhost:* ws://127.0.0.1:*":""),
    "media-src 'self' blob:"+ (configuredMedia?" "+configuredMedia:""),
  ].join("; ");
  const headers=new Headers(request.headers);
  headers.set("Content-Security-Policy",csp);
  const response=NextResponse.next({request:{headers}});
  response.headers.set("Content-Security-Policy",csp);
  return response;
}

export const config={matcher:["/","/workspace"]};
