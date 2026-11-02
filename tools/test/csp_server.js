const http=require('http'),fs=require('fs'),path=require('path');
const root='/tmp/apkx/assets/www';
const CSP=process.argv[2];
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.mjs':'text/javascript','.wasm':'application/wasm','.json':'application/json'};
http.createServer((q,r)=>{let p=decodeURIComponent(q.url.split('?')[0]);if(p==='/')p='/index.html';const f=path.join(root,p);
 if(!f.startsWith(root)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){r.writeHead(404);return r.end();}
 const h={'Content-Type':mime[path.extname(f)]||'application/octet-stream','X-Content-Type-Options':'nosniff'};
 if(f.endsWith('.html'))h['Content-Security-Policy']=CSP;
 r.writeHead(200,h);fs.createReadStream(f).pipe(r);}).listen(8766);
