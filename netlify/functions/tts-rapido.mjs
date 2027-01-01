// Audiolivros — processamento rápido online (opt-in).
// Relay fino para o serviço de leitura em voz alta do Microsoft Edge
// (vozes neurais pt-BR, sem chave/conta). O texto só chega aqui quando
// a pessoa liga "Processamento rápido online" e escolhe uma destas
// vozes; nada é logado nem guardado no servidor. Se o serviço falhar
// ou mudar, o cliente cai para a voz local baixada/navegador.
// Limites: texto curto por chamada, origem do próprio site e teto
// simples por IP para não virar proxy público.
import tls from 'node:tls';
import crypto from 'node:crypto';

const TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const HOST = 'api.msedgeservices.com';
const VOZES = {
  'online:francisca': 'pt-BR-FranciscaNeural',
  'online:antonio': 'pt-BR-AntonioNeural',
};
const ORIGENS = new Set([
  'https://audiolivros-site.netlify.app',
  'http://localhost:8888', 'http://127.0.0.1:8888',
  'http://localhost:8080', 'http://127.0.0.1:8080',
]);
const JANELA_MS = 60000, TETO_JANELA = 60, TETO_CHARS_JANELA = 45000;
const TETO_CONCORRENTES_IP = 3;
const emVoo = new Map(); // ip -> chamadas simultâneas
const uso = new Map();

function secMsGec() {
  let ticks = Date.now() / 1000 + 11644473600;
  ticks -= ticks % 300;
  const inteiro = BigInt(Math.round(ticks)) * 10000000n;
  return crypto.createHash('sha256').update(`${inteiro}${TOKEN}`).digest('hex').toUpperCase();
}
function hex(n) { return crypto.randomBytes(n).toString('hex'); }
function escapar(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ');
}
function quadro(opcode, payload) {
  const dados = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const mascara = crypto.randomBytes(4);
  let cab;
  if (dados.length < 126) { cab = Buffer.alloc(2); cab[1] = 0x80 | dados.length; }
  else if (dados.length < 65536) {
    cab = Buffer.alloc(4); cab[1] = 0x80 | 126; cab.writeUInt16BE(dados.length, 2);
  } else {
    cab = Buffer.alloc(10); cab[1] = 0x80 | 127;
    cab.writeBigUInt64BE(BigInt(dados.length), 2);
  }
  cab[0] = 0x80 | opcode;
  const mascarado = Buffer.from(dados);
  for (let i = 0; i < mascarado.length; i++) mascarado[i] ^= mascara[i % 4];
  return Buffer.concat([cab, mascara, mascarado]);
}

function sintetizar(texto, voz, velocidade) {
  return new Promise((resolve, reject) => {
    const inicio = Date.now();
    let primeiroAudioMs = 0;
    const caminho = `/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key=${TOKEN}` +
      `&ConnectionId=${hex(16)}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=1-143.0.3650.75`;
    const socket = tls.connect({ host: HOST, port: 443, servername: HOST });
    const pedacos = [];
    let buffer = Buffer.alloc(0), handshake = false, pronto = false;
    const timer = setTimeout(() => falhar(new Error('tempo esgotado')), 20000);
    function falhar(e) { clearTimeout(timer); socket.destroy(); reject(e); }
    socket.on('error', falhar);
    socket.on('secureConnect', () => {
      socket.write(
        `GET ${caminho} HTTP/1.1\r\nHost: ${HOST}\r\nUpgrade: websocket\r\n` +
        `Connection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\n` +
        `Sec-WebSocket-Version: 13\r\nPragma: no-cache\r\nCache-Control: no-cache\r\n` +
        `Origin: chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold\r\n` +
        `User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
        `(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0\r\n` +
        `Accept-Language: pt-BR,pt;q=0.9\r\nCookie: muid=${hex(16).toUpperCase()};\r\n\r\n`);
    });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!handshake) {
        const fim = buffer.indexOf('\r\n\r\n');
        if (fim < 0) return;
        const cab = buffer.subarray(0, fim).toString();
        if (!/^HTTP\/1\.1 101/.test(cab)) {
          falhar(new Error('serviço recusou (' + cab.split('\r\n')[0] + ')'));
          return;
        }
        handshake = true;
        buffer = buffer.subarray(fim + 4);
        const agora = new Date().toUTCString().replace('GMT', 'GMT+0000 (Coordinated Universal Time)');
        const config = `X-Timestamp:${agora}\r\nContent-Type:application/json; charset=utf-8\r\n` +
          `Path:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":` +
          `{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},` +
          `"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n`;
        const taxa = `${velocidade >= 1 ? '+' : ''}${Math.round((velocidade - 1) * 100)}%`;
        const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' ` +
          `xml:lang='pt-BR'><voice name='${voz}'><prosody pitch='+0Hz' rate='${taxa}' ` +
          `volume='+0%'>${escapar(texto)}</prosody></voice></speak>`;
        const msg = `X-RequestId:${hex(16)}\r\nContent-Type:application/ssml+xml\r\n` +
          `X-Timestamp:${agora}Z\r\nPath:ssml\r\n\r\n${ssml}`;
        socket.write(quadro(1, config));
        socket.write(quadro(1, msg));
      }
      // Quadros do servidor (sem máscara), possivelmente fragmentados.
      for (;;) {
        if (buffer.length < 2) return;
        const fin = buffer[0] & 0x80, opcode = buffer[0] & 0x0f;
        let len = buffer[1] & 0x7f, off = 2;
        if (len === 126) { if (buffer.length < 4) return; len = buffer.readUInt16BE(2); off = 4; }
        else if (len === 127) {
          if (buffer.length < 10) return;
          len = Number(buffer.readBigUInt64BE(2)); off = 10;
        }
        if (buffer.length < off + len) return;
        const payload = buffer.subarray(off, off + len);
        buffer = buffer.subarray(off + len);
        if (opcode === 9) { socket.write(quadro(10, payload)); continue; }
        if (opcode === 8) {
          if (!pronto) falhar(new Error('serviço encerrou sem áudio'));
          return;
        }
        if (opcode === 2 && payload.length > 2) {
          const n = payload.readUInt16BE(0);
          if (payload.length > 2 + n &&
              payload.subarray(2, 2 + n).toString().includes('Path:audio')) {
            if (!primeiroAudioMs) primeiroAudioMs = Date.now() - inicio;
            pedacos.push(payload.subarray(2 + n));
          }
        } else if (opcode === 1) {
          const textoQuadro = payload.toString();
          if (textoQuadro.includes('Path:turn.end')) {
            pronto = true;
            clearTimeout(timer);
            socket.end();
            const audio = Buffer.concat(pedacos);
            if (!audio.length) { reject(new Error('serviço devolveu áudio vazio')); return; }
            resolve({ audio, primeiroAudioMs, totalMs: Date.now() - inicio });
            return;
          }
        }
        if (!fin) continue;
      }
    });
  });
}

export default async (req, context) => {
  const origem = req.headers.get('origin') || '';
  if (req.method !== 'POST') return new Response('Método não permitido', { status: 405 });
  if (!ORIGENS.has(origem)) return new Response('Origem não permitida', { status: 403 });
  if (req.headers.get('x-audiolivros-consentimento') !== 'online-rapido') {
    return new Response('Consentimento ausente', { status: 403 });
  }
  const tamanhoCorpo = Number(req.headers.get('content-length')) || 0;
  if (tamanhoCorpo > 8192) return new Response('Pedido grande demais', { status: 413 });
  const ip = (context && context.ip) || req.headers.get('x-nf-client-connection-ip') || 'local';
  if ((emVoo.get(ip) || 0) >= TETO_CONCORRENTES_IP) {
    return new Response('Muitas chamadas ao mesmo tempo', {
      status: 429, headers: { 'Retry-After': '5' } });
  }
  /* Corpo lido com teto real (content-length pode faltar/mentir)
     e schema fechado: só texto/voz/velocidade com tipos certos. */
  let bruto;
  try { bruto = await req.text(); } catch { return new Response('Pedido inválido', { status: 400 }); }
  if (bruto.length > 8192) return new Response('Pedido grande demais', { status: 413 });
  let corpo;
  try { corpo = JSON.parse(bruto); } catch { return new Response('Pedido inválido', { status: 400 }); }
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo) ||
      typeof corpo.texto !== 'string' || typeof corpo.voz !== 'string' ||
      (corpo.velocidade != null && typeof corpo.velocidade !== 'number')) {
    return new Response('Pedido inválido', { status: 400 });
  }
  const texto = corpo.texto.replace(/\s+/g, ' ').trim();
  const voz = VOZES[corpo.voz];
  const velocidade = Math.min(2, Math.max(0.5, corpo.velocidade || 1));
  if (!voz || !texto || texto.length > 1200) {
    return new Response('Texto ou voz inválidos', { status: 400 });
  }
  /* Teto por chamadas E por caracteres na janela: pré-gerar livro
     inteiro não vira rajada contra o serviço de terceiros. */
  const agora = Date.now();
  const lista = (uso.get(ip) || []).filter((r) => agora - r.t < JANELA_MS);
  const charsJanela = lista.reduce((x, r) => x + r.chars, 0);
  if (lista.length >= TETO_JANELA || charsJanela + texto.length > TETO_CHARS_JANELA) {
    return new Response('Muitas chamadas; tente em instantes', {
      status: 429, headers: { 'Retry-After': '30' } });
  }
  lista.push({ t: agora, chars: texto.length }); uso.set(ip, lista);
  if (uso.size > 500) {
    for (const [k, v] of uso) if (!v.length || agora - v[v.length - 1].t > JANELA_MS) uso.delete(k);
  }
  emVoo.set(ip, (emVoo.get(ip) || 0) + 1);
  try {
    const { audio, primeiroAudioMs, totalMs } = await sintetizar(texto, voz, velocidade);
    return new Response(audio, {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'private, no-store',
        'X-Primeiro-Audio-Ms': String(primeiroAudioMs),
        'X-Total-Ms': String(totalMs),
      },
    });
  } catch (e) {
    console.error('tts-rapido:', e && e.message); // sem texto do livro no log
    return new Response('Voz online indisponível agora', { status: 502 });
  } finally {
    emVoo.set(ip, Math.max(0, (emVoo.get(ip) || 1) - 1));
  }
};
