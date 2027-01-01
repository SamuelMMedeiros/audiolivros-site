/*
 * Audiolivros — motor Kokoro (Dora e companhia) em Web Worker.
 *
 * Kokoro-82M v1.0 ONNX quantizado (Apache-2.0), rodando 100% no
 * aparelho: o texto do livro nunca sai daqui. A fonemização é
 * pt-BR de verdade (eSpeak NG via piper_phonemize, o mesmo do
 * motor Piper) e os fonemas IPA são mapeados para o vocabulário
 * do Kokoro (tokenizer.json da revisão pinada). Testado fora do
 * navegador com o mesmo modelo/voz: Dora gera áudio pt-BR.
 *
 * Entradas do modelo: input_ids (int64), style (float32 [1,256],
 * linha do arquivo da voz escolhida pelo nº de tokens, como no
 * kokoro-js) e speed. Mistura de vozes = média ponderada das
 * linhas de estilo (Dora+Alex, Dora Personalizada).
 */
'use strict';

var ORT_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
var PHON_BASE = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/';

/* Vocabulário do Kokoro (tokenizer.json, revisão 1939ad2a). */
var VOCAB = {"$":0,";":1,":":2,",":3,".":4,"!":5,"?":6,"—":9,"…":10,"\"":11,"(":12,")":13,"“":14,"”":15," ":16,"̃":17,"ʣ":18,"ʥ":19,"ʦ":20,"ʨ":21,"ᵝ":22,"ꭧ":23,"A":24,"I":25,"O":31,"Q":33,"S":35,"T":36,"W":39,"Y":41,"ᵊ":42,"a":43,"b":44,"c":45,"d":46,"e":47,"f":48,"h":50,"i":51,"j":52,"k":53,"l":54,"m":55,"n":56,"o":57,"p":58,"q":59,"r":60,"s":61,"t":62,"u":63,"v":64,"w":65,"x":66,"y":67,"z":68,"ɑ":69,"ɐ":70,"ɒ":71,"æ":72,"β":75,"ɔ":76,"ɕ":77,"ç":78,"ɖ":80,"ð":81,"ʤ":82,"ə":83,"ɚ":85,"ɛ":86,"ɜ":87,"ɟ":90,"ɡ":92,"ɥ":99,"ɨ":101,"ɪ":102,"ʝ":103,"ɯ":110,"ɰ":111,"ŋ":112,"ɳ":113,"ɲ":114,"ɴ":115,"ø":116,"ɸ":118,"θ":119,"œ":120,"ɹ":123,"ɾ":125,"ɻ":126,"ʁ":128,"ɽ":129,"ʂ":130,"ʃ":131,"ʈ":132,"ʧ":133,"ʊ":135,"ʋ":136,"ʌ":138,"ɣ":139,"ɤ":140,"χ":142,"ʎ":143,"ʒ":147,"ʔ":148,"ˈ":156,"ˌ":157,"ː":158,"ʰ":162,"ʲ":164,"↓":169,"→":171,"↗":172,"↘":173,"ᵻ":177};

var ort = null;
var session = null;
var estilos = {};      // bin -> Float32Array (512x256)
var phonWasm = null;
var phonData = null;
var phonModule = null;
var phonCalls = 0;
/* O Emscripten captura Module.print UMA vez na criação do módulo
   (var out = Module["print"]): reassinar mod.print depois não
   muda nada e a saída some — foi o que derrubou a Dora no POCO
   ("não consegui preparar a frase"). Por isso o print passado na
   criação escreve nestas variáveis compartilhadas. */
var phonLines = null;
var phonErrLines = null;
var queue = Promise.resolve();

/* Motor guardado no Cache Storage: depois do download da voz,
   fonemizador/ORT abrem sem internet (o SW também guarda os
   scripts; aqui ficam wasm/data, que o worker busca direto). */
var MOTOR_CACHE = 'audiolivros-motor-v2';
function fetchBuffer(url) {
  function daRede() {
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error('download do motor falhou (' + res.status + ')');
      var copia = res.clone();
      if (self.caches) {
        caches.open(MOTOR_CACHE).then(function (c) { return c.put(url, copia); })
          .catch(function () {});
      }
      return res.arrayBuffer();
    });
  }
  if (!self.caches) return daRede();
  return caches.open(MOTOR_CACHE).then(function (c) {
    return c.match(url);
  }).then(function (guardado) {
    return guardado ? guardado.arrayBuffer().then(function (b) {
      return b.byteLength ? b : daRede();
    }) : daRede();
  }).catch(daRede);
}


/* Script do motor pelo cache explícito (blob): o SW não intercepta
   cross-origin e nunca mais apaga este cache. Sem rede e com motor
   baixado, abre offline; sem cache, baixa uma vez e guarda. */
function carregarScriptMotor(url) {
  return fetchBuffer(url).then(function (buf) {
    var blob = new Blob([buf], { type: 'text/javascript' });
    importScripts(URL.createObjectURL(blob));
  });
}
function blobUrl(buf, tipo) {
  return URL.createObjectURL(new Blob([buf], { type: tipo }));
}

function ensureRuntime() {
  if (ort && phonWasm && phonData) return Promise.resolve();
  var prepararOrt = ort ? Promise.resolve() : Promise.all([
    carregarScriptMotor(ORT_BASE + 'ort.min.js'),
    fetchBuffer(ORT_BASE + 'ort-wasm-simd-threaded.wasm'),
    fetchBuffer(ORT_BASE + 'ort-wasm-simd-threaded.mjs')
  ]).then(function (parts) {
    ort = self.ort;
    if (!ort) throw new Error('motor de voz não carregou');
    var nucleos = navigator.hardwareConcurrency || 1;
    ort.env.wasm.numThreads = !self.crossOriginIsolated ||
      (navigator.deviceMemory && navigator.deviceMemory <= 2) ? 1
      : nucleos >= 6 ? 4 : nucleos >= 4 ? 2 : 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = {
      wasm: blobUrl(parts[1], 'application/wasm'),
      mjs: blobUrl(parts[2], 'text/javascript')
    };
  });
  return prepararOrt.then(function () {
    if (phonWasm && phonData) return null;
    return Promise.all([
      fetchBuffer(PHON_BASE + 'piper_phonemize.wasm'),
      fetchBuffer(PHON_BASE + 'piper_phonemize.data'),
      typeof self.createPiperPhonemize === 'function'
        ? Promise.resolve() : carregarScriptMotor(PHON_BASE + 'piper_phonemize.js')
    ]).then(function (parts) {
      phonWasm = parts[0];
      phonData = parts[1];
    });
  });
}

function newPhonemizer() {
  phonCalls = 0;
  return self.createPiperPhonemize({
    wasmBinary: phonWasm.slice(0),
    getPreloadedPackage: function () { return phonData.slice(0); },
    print: function (data) { if (phonLines) phonLines.push(data); },
    printErr: function (data) { if (phonErrLines) phonErrLines.push(data); },
    locateFile: function (path) {
      if (path.endsWith('.wasm')) return PHON_BASE + 'piper_phonemize.wasm';
      if (path.endsWith('.data')) return PHON_BASE + 'piper_phonemize.data';
      return path;
    }
  }).then(function (mod) { phonModule = mod; return mod; });
}

/* Texto -> fonemas IPA pt-BR (array de símbolos). Falha de
   fonemização tenta uma vez com módulo novo antes de desistir:
   o fonemizador vaza memória e pode abortar no meio do livro. */
function phonemize(text) {
  return phonemizeUma(text).catch(function () {
    phonModule = null;
    return phonemizeUma(text);
  });
}
function phonemizeUma(text) {
  var preparar = (!phonModule || phonCalls >= 40)
    ? newPhonemizer() : Promise.resolve(phonModule);
  return preparar.then(function (mod) {
    phonCalls++;
    var lines = [];
    var errLines = [];
    phonLines = lines;
    phonErrLines = errLines;
    try {
      mod.callMain([
        '-l', 'pt-br',
        '--input', JSON.stringify([{ text: text }]),
        '--espeak_data', '/espeak-ng-data'
      ]);
    } finally {
      phonLines = null;
      phonErrLines = null;
    }
    for (var i = 0; i < lines.length; i++) {
      try {
        var parsed = JSON.parse(lines[i]);
        if (parsed && Array.isArray(parsed.phonemes)) return parsed.phonemes;
      } catch (e) { /* linha que não é JSON: ignora */ }
    }
    var detalhe = errLines.join(' ').slice(0, 120);
    throw new Error('fonemização pt-BR não retornou fonemas' +
      (detalhe ? ' (' + detalhe + ')' : ''));
  });
}

/* Backend WASM multithread importa módulo via blob:; se o navegador
   recusar (CSP/isolamento), tenta de novo com 1 thread em vez de
   derrubar a voz — lento é melhor que mudo. */
function criarSessao(modelBuffer) {
  var opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  return ort.InferenceSession.create(modelBuffer, opts).catch(function (e) {
    if (ort.env.wasm.numThreads > 1) {
      ort.env.wasm.numThreads = 1;
      return ort.InferenceSession.create(modelBuffer, opts);
    }
    opts.graphOptimizationLevel = 'basic';
    return ort.InferenceSession.create(modelBuffer, opts);
  });
}

function initKokoro(modelBuffer, bins, forceWasm) {
  return ensureRuntime().then(function () {
    estilos = {};
    Object.keys(bins || {}).forEach(function (nome) {
      estilos[nome] = new Float32Array(bins[nome]);
    });
    var liberar = session && session.release
      ? session.release().catch(function () {}) : Promise.resolve();
    return liberar.then(function () {
      /* O modelo baixado é q8 (quantização dinâmica): no WebGPU ele
         pode travar/gerar áudio errado; WebGPU só é rápido com fp32
         (326 MB). Com q8, o caminho certo é WASM multithread
         (Document-Isolation-Policy libera SharedArrayBuffer). */
      return criarSessao(modelBuffer);
    }).then(function (s) {
      session = s;
      /* Aquecimento completo: fonemizador + inferência curta real
         antes de declarar quente. Sem isso a 1ª frase pagava
         eSpeak/JIT/alocação na frente do usuário (17s no POCO). */
      var primeiroBin = Object.keys(estilos)[0];
      var aquecer = primeiroBin
        ? sintetizarPedaco('Olá.', [{ bin: primeiroBin, peso: 1 }], 1)
        : Promise.resolve(null);
      return aquecer.then(function () {
        return { sampleRate: 24000, diag: diagMotor() };
      });
    });
  });
}

/* Linha de estilo da voz (mistura ponderada quando houver). */
function estiloPara(receita, nTokens) {
  var linha = Math.min(Math.max(nTokens - 2, 0), 509);
  var saida = new Float32Array(256);
  var total = 0;
  receita.forEach(function (parte) {
    var dados = estilos[parte.bin];
    if (!dados) throw new Error('voz não baixada neste aparelho');
    var peso = parte.peso == null ? 1 : parte.peso;
    total += peso;
    var base = linha * 256;
    for (var i = 0; i < 256; i++) saida[i] += dados[base + i] * peso;
  });
  if (total > 0 && total !== 1) {
    for (var j = 0; j < 256; j++) saida[j] /= total;
  }
  return saida;
}

/* Frase longa vira pedaços de até ~420 caracteres em fronteira de
   palavra/pontuação: o Kokoro aceita no máximo 510 tokens. */
function pedacos(texto) {
  var limpo = String(texto || '').replace(/\s+/g, ' ').trim();
  if (limpo.length <= 420) return limpo ? [limpo] : [];
  var partes = [];
  var resto = limpo;
  while (resto.length > 420) {
    var corte = resto.lastIndexOf('. ', 420);
    if (corte < 200) corte = resto.lastIndexOf(', ', 420);
    if (corte < 200) corte = resto.lastIndexOf(' ', 420);
    if (corte < 200) corte = 420;
    partes.push(resto.slice(0, corte + 1).trim());
    resto = resto.slice(corte + 1).trim();
  }
  if (resto) partes.push(resto);
  return partes.filter(Boolean);
}

var ultimoDiag = null;
function diagMotor() {
  return { isolado: !!self.crossOriginIsolated,
    threads: ort && ort.env.wasm.numThreads,
    nucleos: navigator.hardwareConcurrency || 1,
    memoriaGB: navigator.deviceMemory || null };
}
function sintetizarPedaco(texto, receita, speed) {
  var t0 = Date.now();
  return phonemize(texto).then(function (fonemas) {
    var msFon = Date.now() - t0;
    var ids = [0];
    fonemas.forEach(function (f) {
      // Símbolo fora do vocabulário é descartado (normalizador do
      // tokenizer oficial faz o mesmo), nunca vira outro som.
      if (Object.prototype.hasOwnProperty.call(VOCAB, f)) ids.push(VOCAB[f]);
    });
    ids.push(0);
    if (ids.length <= 2) throw new Error('frase sem som para esta voz');
    if (ids.length > 510) ids = ids.slice(0, 509).concat(0);
    var feeds = {
      input_ids: new ort.Tensor('int64', ids, [1, ids.length]),
      style: new ort.Tensor('float32', estiloPara(receita, ids.length), [1, 256]),
      speed: new ort.Tensor('float32',
        [Math.min(2, Math.max(0.5, speed || 1))], [1])
    };
    var t1 = Date.now();
    return session.run(feeds).then(function (out) {
      ultimoDiag = Object.assign(diagMotor(),
        { msFonemizar: msFon, msInferir: Date.now() - t1,
          tokens: ids.length });
      return out;
    }).catch(function (e) {
      throw new Error('inferência da voz falhou: ' +
        String((e && e.message) || e).slice(0, 140));
    });
  }).then(function (out) {
    return out.waveform.data;
  });
}

function synthesize(text, receita, speed) {
  if (!session) return Promise.reject(new Error('voz não preparada'));
  var partes = pedacos(text);
  if (!partes.length) return Promise.reject(new Error('frase vazia'));
  var resultado = Promise.resolve([]);
  partes.forEach(function (parte) {
    resultado = resultado.then(function (acumulado) {
      return sintetizarPedaco(parte, receita, speed).then(function (pcm) {
        acumulado.push(pcm);
        return acumulado;
      });
    });
  });
  return resultado.then(function (lista) {
    var total = lista.reduce(function (s, p) { return s + p.length; }, 0);
    var junto = new Float32Array(total);
    var pos = 0;
    lista.forEach(function (p) { junto.set(p, pos); pos += p.length; });
    if (!junto.length) throw new Error('a voz não gerou som nesta frase');
    return { pcm: junto, sampleRate: 24000, diag: ultimoDiag };
  });
}

self.onmessage = function (event) {
  var msg = event.data || {};
  var id = msg.id;
  queue = queue.then(function () {
    if (msg.type === 'init') return initKokoro(msg.model, msg.bins, msg.forceWasm);
    if (msg.type === 'bins') {
      Object.keys(msg.bins || {}).forEach(function (nome) {
        estilos[nome] = new Float32Array(msg.bins[nome]);
      });
      return {};
    }
    if (msg.type === 'speak') return synthesize(msg.text, msg.receita, msg.speed);
    if (msg.type === 'release') {
      var liberar = session && session.release
        ? session.release().catch(function () {}) : Promise.resolve();
      session = null;
      estilos = {};
      return liberar.then(function () { return {}; });
    }
    throw new Error('pedido desconhecido para o motor de voz');
  }).then(function (result) {
    if (msg.type === 'speak') {
      var buffer = result.pcm.buffer.slice(
        result.pcm.byteOffset, result.pcm.byteOffset + result.pcm.byteLength);
      self.postMessage(
        { id: id, ok: true, pcm: buffer, sampleRate: result.sampleRate,
          diag: result.diag }, [buffer]);
    } else {
      self.postMessage({ id: id, ok: true,
        sampleRate: result && result.sampleRate, diag: result && result.diag });
    }
  }).catch(function (error) {
    self.postMessage({
      id: id, ok: false,
      error: (error && error.message) || 'A voz falhou nesta frase. Tente de novo.'
    });
  });
};
