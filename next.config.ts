import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader:false,
  turbopack:{root:process.cwd()},
  distDir:process.env.MEMOMIND_DIST_DIR || ".next",
  logging:{incomingRequests:false},
  serverExternalPackages:["pg","pdfkit"],
  async headers() {
    return [{source:"/:path*",headers:[
      {key:"X-Content-Type-Options",value:"nosniff"},
      {key:"X-Frame-Options",value:"DENY"},
      {key:"Referrer-Policy",value:"no-referrer"},
      {key:"Permissions-Policy",value:"microphone=(self), camera=(), geolocation=()"},
    ]}];
  }
};
export default config;
