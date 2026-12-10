export default async function handler(req, res) {
  // --- GÜVENLİK: DOMAIN KORUMASI ---
  const izinVerilenDomain = 'saraydorf.de';

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const referer = req.headers.referer || '';
  const origin = req.headers.origin || '';
  let requestHost = '';

  try {
    if (origin) requestHost = new URL(origin).hostname;
    else if (referer) requestHost = new URL(referer).hostname;
  } catch (e) {}

  const isAllowed =
    requestHost === izinVerilenDomain ||
    requestHost.endsWith('.' + izinVerilenDomain);

  if (!isAllowed) {
    return res.status(403).send(`Hata: Bu proxy servisi sadece ${izinVerilenDomain} uzerinde calisir.`);
  }
  // ----------------------------------

  const targetUrl = req.query.url;

  if (!targetUrl) {
    return res.status(400).send('Hata: URL parametresi eksik.');
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
  } catch (e) {
    return res.status(400).send('Hata: Geçersiz URL.');
  }

  try {
    const response = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Referer': parsedTarget.origin + '/',
      },
      redirect: 'follow',
    });

    const effectiveUrl = response.url;
    const contentType = response.headers.get('content-type') || '';

    if (contentType) {
      res.setHeader('Content-Type', contentType);
    }

    if (
      effectiveUrl.includes('.m3u8') ||
      contentType.includes('mpegurl') ||
      contentType.includes('x-mpegurl')
    ) {
      const text = await response.text();

      if (text.includes('#EXTM3U')) {
        const protocol = req.headers['x-forwarded-proto'] || 'https';
        const proxySelf = `${protocol}://${req.headers.host}/api/proxy?url=`;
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

        return res.status(response.status).send(lines.join('\n'));
      }
    }

    const arrayBuffer = await response.arrayBuffer();
    return res.status(response.status).send(Buffer.from(arrayBuffer));

  } catch (err) {
    return res.status(502).send('Sunucu bağlantı hatası: ' + err.message);
  }
}
