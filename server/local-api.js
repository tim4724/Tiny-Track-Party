'use strict';

// What this dev server's routes share: the authoring editors (server/artwork.js,
// server/trailer.js) answer this machine alone and take writes only from their own
// page, and media goes out in byte ranges.

const localAddress = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/;
const localHost = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

// True when it has answered: a request from another machine, or a write from
// another origin.
function refuseRemote(req, res, scheme, sendJson) {
  if (!localAddress.test(req.socket.remoteAddress) || !localHost.test(req.headers.host)) {
    sendJson(res, 403, { error: 'The editor is available on localhost.' });
    return true;
  }
  if (req.method === 'POST' && (req.headers.origin !== `${scheme}://${req.headers.host}` ||
      req.headers['content-type']?.split(';')[0] !== 'application/json')) {
    sendJson(res, 403, { error: 'Open the editor on this server.' });
    return true;
  }
  return false;
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 64 * 1024) {
      request.resume();
      throw new Error('Request is too large.');
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

// A buffered body, answering a byte range when one is asked for. Media elements
// need 206 responses to compute a duration and to seek: a streamed file over a
// plain 200 reports duration = Infinity and cannot seek.
function sendBody(req, res, data, headers, ranged = true) {
  const total = data.length;
  headers['Accept-Ranges'] = 'bytes';
  const m = ranged && req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
  if (m && (m[1] || m[2])) {
    const start = Math.max(0, m[1] ? parseInt(m[1], 10) : total - parseInt(m[2], 10));
    const end = Math.min(m[1] && m[2] ? parseInt(m[2], 10) : total - 1, total - 1);
    if (start > end) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
    headers['Content-Length'] = end - start + 1;
    res.writeHead(206, headers);
    res.end(data.subarray(start, end + 1));
    return;
  }
  headers['Content-Length'] = total;
  res.writeHead(200, headers);
  res.end(data);
}

module.exports = { refuseRemote, readJson, sendBody };
