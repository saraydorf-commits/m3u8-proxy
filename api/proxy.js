export const config = {
  runtime: 'edge', // Bellek taşmasını (Out of Memory) önleyen hafif Edge motoru
};

export default async function handler(request) {
  // --- GÜVENLİK: DOMAIN KORUMASI ---
  const izinVerilenDomain = 'saraydorf.de';

  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  };

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  const referer = request.headers.get('referer') || '';
  const origin = request.headers.get('origin') || '';
  let requestHost = '';

  try {
    if (origin) requestHost = new URL(origin).hostname;
    else if (referer) requestHost = new URL(referer).hostname;
  } catch (e) {}

  const isAllowed =
    requestHost === izinVerilenDomain ||
    requestHost.endsWith('.' + izinVerilenDomain);

  if (!isAllowed) {
    return new Response(`Hata: Bu proxy servisi sadece ${izinVerilenDomain} uzerinde calisir.`, {
      status: 403,
      headers: corsHeaders,
    });
  }
  // ----------------------------------

  const reqUrl = new URL(request.url);
  const targetUrl = reqUrl.searchParams.get('url');

  if (!targetUrl) {
    return new Response('Hata: URL parametresi eksik.', { status: 400, headers: corsHeaders });
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
  } catch (e) {
    return new Response('Hata: Geçersiz URL.', { status: 400, headers: corsHeaders });
  }

  try {
    const response = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'VLC/3.0.18 LibVLC/3.0.18',
        'Accept': '*/*',
        'Referer': parsedTarget.origin + '/',
      },
      redirect: 'follow',
    });

    const effectiveUrl = response.url;
    const contentType = response.headers.get('content-type') || '';

    const responseHeaders = new Headers(corsHeaders);
    if (contentType) {
      responseHeaders.set('Content-Type', contentType);
    }

    const isM3u8 =
      effectiveUrl.toLowerCase().includes('.m3u8') ||
      contentType.toLowerCase().includes('mpegurl') ||
      contentType.toLowerCase().includes('x-mpegurl');

    if (isM3u8) {
      const text = await response.text();

      if (text.includes('#EXTM3U')) {
        const proxySelf = `${reqUrl.origin}${reqUrl.pathname}?url=`;
        const baseUrl = effectiveUrl.substring(0, effectiveUrl.lastIndexOf('/') + 1);
        const effectiveOrigin = new URL(effectiveUrl).origin;

        const toProxyUrl = (rawUrl) => {
          let fullUrl = rawUrl.trim();
          if (!fullUrl.startsWith('http://') && !fullUrl.startsWith('https://')) {
            fullUrl = fullUrl.startsWith('/') ? effectiveOrigin + fullUrl : baseUrl + fullUrl;
          }
          return proxySelf + encodeURIComponent(fullUrl);
        };

        const lines = text.split('\n').map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return trimmed.replace(/URI="([^"]+)"/g, (_, uri) => `URI="${toProxyUrl(uri)}"`);
          }
          return toProxyUrl(trimmed);
        });

        return new Response(lines.join('\n'), {
          status: response.status,
          headers: responseHeaders,
        });
      }
    }

    // Video parçalarını RAM'e almadan doğrudan stream olarak aktar
    return new Response(response.body, {
      status: response.status,
      headers: responseHeaders,
    });
  } catch (err) {
    return new Response('Sunucu bağlantı hatası: ' + err.message, {
      status: 502,
      headers: corsHeaders,
    });
  }
}
