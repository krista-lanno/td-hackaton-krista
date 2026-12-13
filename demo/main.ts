const app = document.getElementById('app')!;
app.textContent = 'hello, deployed skeleton';
const proto = location.protocol === 'https:' ? 'wss' : 'ws';
const ws = new WebSocket(`${proto}://${location.host}/ws`);
ws.onmessage = (e) => { app.textContent = `ws: ${e.data}`; };
