import http from 'http';
import https from 'https';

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

  const fetchWithRedirect = (urlStr, redirectCount = 0) => {
    return new Promise((resolve, reject) => {
      if (redirectCount > 5) return reject(new Error('Çok fazla yönlendirme'));

      let parsed;
      try {
        parsed = new URL(urlStr);
      } catch (e) {
        return reject(new Error('Geçersiz URL'));
      }

      const client = parsed.protocol === 'https:' ? https : http;
      const options = {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        insecureHTTPParser: true, // Standart dışı IPTV sunucu başlıklarına izin verir
        rejectUnauthorized: false, // SSL sertifika hatalarını yoksayar
        timeout: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': '*/*',
          'Connection': 'close'
        }
      };

      const request = client.request(options, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          const nextUrl = new URL(response.headers.location, urlStr).href;
          response.resume();
          return resolve(fetchWithRedirect(nextUrl, redirectCount + 1));
        }

        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          resolve({
            statusCode: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks),
            effectiveUrl: urlStr
          });
        });
      });

      request.on('timeout', () => {
        request.destroy();
        reject(new Error('Bağlantı zaman aşımına uğradı (Sunucu IP adresini engelliyor olabilir)'));
      });

      request.on('error', (err) => reject(err));
      request.end();
    });
  };

  try {
    const result = await fetchWithRedirect(targetUrl);
    const contentType = result.headers['content-type'] || '';

    if (contentType) {
      res.setHeader('Content-Type', contentType);
    }

    if (
      result.effectiveUrl.includes('.m3u8') ||
      contentType.includes('mpegurl') ||
      contentType.includes('x-mpegurl')
    ) {
      const text = result.body.toString('utf8');

      if (text.includes('#EXTM3U')) {
        const protocol = req.headers['x-forwarded-proto'] || 'https';
        const proxySelf = `${protocol}://${req.headers.host}/api/proxy?url=`;
        const baseUrl = result.effectiveUrl.substring(0, result.effectiveUrl.lastIndexOf('/') + 1);
        const effectiveOrigin = new URL(result.effectiveUrl).origin;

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

        return res.status(result.statusCode).send(lines.join('\n'));
      }
    }

    return res.status(result.statusCode).send(result.body);

  } catch (err) {
    return res.status(502).send('Sunucu bağlantı hatası: ' + err.message);
  }
}
