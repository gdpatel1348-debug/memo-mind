const backend = process.env.MEMOMIND_BACKEND_ORIGIN;
const supabaseApi = 'https://ojjgyzuxrtusuupukfhg.supabase.co/functions/v1/memomind';

if (backend) {
  const url = new URL(backend);
  if (url.protocol !== 'https:' || url.origin !== backend) {
    throw new Error('MEMOMIND_BACKEND_ORIGIN must be a bare HTTPS origin.');
  }
}

export const config = {
  framework: null,
  installCommand: '',
  buildCommand: '',
  outputDirectory: 'public',
  rewrites: backend
    ? [{ source: '/:path*', destination: backend + '/:path*' }]
    : [
        { source: '/api/v1/:path*', destination: supabaseApi + '/:path*' },
        { source: '/workspace', destination: '/index.html' },
        { source: '/login', destination: '/index.html' },
        { source: '/signup', destination: '/index.html' },
      ],
};
