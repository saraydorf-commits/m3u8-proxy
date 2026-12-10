import http from 'http';
import https from 'https';

export default async function handler(req, res) {
  // --- GÜVENLİK: DOMAIN KORUMASI ---
  const izinVerilenDomain = 'saraydorf.de';

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');

  // Canlı yayının donmasını önlemek için önbelleği (Cache) tamamen kapat
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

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

  const connectStream = (urlStr, redirectCount = 0) => {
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
        insecureHTTPParser: true,
        rejectUnauthorized: false,
        timeout: 15000,
        headers: {
          // IPTV sunucularının kabul ettiği VLC istemci kimliği
          'User-Agent': 'VLC/3.0.18 LibVLC/3.0.18',
          'Accept': '*/*',
          'Connection': 'close'
        }
      };

      const request = client.request(options, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          const nextUrl = new URL(response.headers.location, urlStr).href;
          response.resume();
          return resolve(connectStream(nextUrl, redirectCount + 1));
        }
        resolve({ response, effectiveUrl: urlStr });
      });

      request.on('timeout', () => {
        request.destroy();
        reject(new Error('Bağlantı zaman aşımına uğradı'));
      });

      request.on('error', (err) => reject(err));
      request.end();
    });
  };

  try {
    const { response, effectiveUrl } = await connectStream(targetUrl);
    const contentType = response.headers['content-type'] || '';

    if (contentType) {
      res.setHeader('Content-Type', contentType);
    }

    const isM3u8 =
      effectiveUrl.toLowerCase().includes('.m3u8') ||
      contentType.toLowerCase().includes('mpegurl') ||
      contentType.toLowerCase().includes('x-mpegurl');

    if (isM3u8) {
      // M3U8 listesini oku ve içindeki linkleri proxy'ye yönlendir
      const chunks = [];
      for await (const chunk of response) {
        chunks.push(chunk);
      }
      const text = Buffer.concat(chunks).toString('utf8');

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

      return res.status(response.statusCode).send(lines.join('\n'));
    } else {
      // Canlı akışı (.ts parçalarını) hafızada bekletmeden anında oynatıcıya aktar (Streaming)
      res.status(response.statusCode);
      
      // İzleyici sayfayı kapatırsa arka plan bağlantısını hemen kes
      req.on('close', () => {
        response.destroy();
      });

      response.pipe(res);
    }
  } catch (err) {
    return res.status(502).send('Sunucu bağlantı hatası: ' + err.message);
  }
}
