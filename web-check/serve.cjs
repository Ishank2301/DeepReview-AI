const {createServer} = require('node:http');
const {readFileSync} = require('node:fs');
const handler = require('./api/review.js').default;
const html = readFileSync('index.html');
createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  res.setHeader('X-Content-Type-Options','nosniff');
  if (req.method === 'GET' && path === '/') {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.end(html);
  }
  if (!['/api/health','/api/review'].includes(path)) return res.writeHead(404).end();
  if (req.method === 'POST') {
    if (path !== '/api/review') return res.writeHead(405).end();
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return res.writeHead(415).end();
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 131072) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      req.body = JSON.parse(Buffer.concat(chunks).toString());
    } catch { return res.writeHead(400).end(); }
  }
  res.status = code => {res.statusCode = code; return res;};
  res.json = data => {res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
  handler(req,res);
}).listen(8080,'0.0.0.0');
