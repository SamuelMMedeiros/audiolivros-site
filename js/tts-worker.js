/*
 * Audiolivros — motor das vozes neurais (Piper) em Web Worker.
 *
 * Roda fora da tela principal para a narração nunca congelar a
 * interface. Tudo é local: o texto do livro nunca sai do aparelho;
 * as únicas chamadas de rede são os downloads pinados do motor
 * (jsDelivr) na primeira vez que uma voz neural é usada.
 *
 * Peças (versões pinadas, conferidas em 22/12/2026):
 *   - onnxruntime-web 1.22.0 (MIT), build wasm multithread quando
 *     a página está isolada (Document-Isolation-Policy no Netlify,
 *     sem quebrar o popup de login do Google);
 *   - @diffusionstudio/piper-wasm 1.0.0: fonemizador piper_phonemize
 *     com eSpeak NG (GPL-3.0-or-later; créditos na tela de Vozes).
 *
 * O fonemizador vaza memória a cada callMain (é um programa de linha
 * de comando); a instância é trocada a cada 6 frases reusando os
 * buffers já baixados, sem nova rede.
 */
'use strict';

var ORT_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
var PHON_BASE = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/';

var ort = null;
var session = null;
var config = null;
var validIds = null;
var phonWasm = null;   // ArrayBuffer do piper_phonemize.wasm
var phonData = null;   // ArrayBuffer do piper_phonemize.data (eSpeak)
var phonModule = null;
var phonCalls = 0;
/* O Emscripten captura Module.print UMA vez na criação do módulo
   (var out = Module["print"]): reassinar mod.print depois não
   muda nada e a saída some — foi o que derrubou as vozes neurais
   no POCO. O print da criação escreve nestas variáveis. */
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
  }).then(function (mod) {
    phonModule = mod;
    return mod;
  });
}

function phonemize(text, espeakVoice) {
  return phonemizeUma(text, espeakVoice).catch(function () {
    phonModule = null;
    return phonemizeUma(text, espeakVoice);
  });
}
function phonemizeUma(text, espeakVoice) {
  var preparar = (!phonModule || phonCalls >= 40)
    ? newPhonemizer()
    : Promise.resolve(phonModule);
  return preparar.then(function (mod) {
    phonCalls++;
    var lines = [];
    var errLines = [];
    phonLines = lines;
    phonErrLines = errLines;
    try {
      mod.callMain([
        '-l', espeakVoice || 'pt-br',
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
        if (parsed && Array.isArray(parsed.phoneme_ids)) return parsed.phoneme_ids;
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

function initVoice(modelBuffer, modelConfig) {
  return ensureRuntime().then(function () {
    config = modelConfig;
    validIds = {};
    var map = config.phoneme_id_map || {};
    Object.keys(map).forEach(function (k) {
      (map[k] || []).forEach(function (id) { validIds[id] = true; });
    });
    var liberar = session && session.release
      ? session.release().catch(function () {})
      : Promise.resolve();
    return liberar.then(function () {
      return criarSessao(modelBuffer);
    }).then(function (s) {
      session = s;
      return synthesize('Olá.', 1)
        .then(function () {
          return { sampleRate: (config.audio && config.audio.sample_rate) || 22050,
            diag: { isolado: !!self.crossOriginIsolated,
              threads: ort && ort.env.wasm.numThreads,
              nucleos: navigator.hardwareConcurrency || 1 } };
        });
    });
  });
}

function synthesize(text, speed) {
  if (!session || !config) return Promise.reject(new Error('voz neural não preparada'));
  var inference = config.inference || {};
  var noiseScale = inference.noise_scale == null ? 0.5 : inference.noise_scale;
  var noiseW = inference.noise_w == null ? 0.333 : inference.noise_w;
  var baseLength = inference.length_scale == null ? 1 : inference.length_scale;
  var lengthScale = baseLength / Math.min(2, Math.max(0.5, speed || 1));
  return phonemize(text, config.espeak && config.espeak.voice).then(function (ids) {
    // Só ids que esta voz conhece (mapas novos têm símbolos extras).
    var filtered = ids.filter(function (id) { return validIds[id]; });
    if (!filtered.length) throw new Error('frase sem som para esta voz');
    var feeds = {
      input: new ort.Tensor('int64', filtered, [1, filtered.length]),
      input_lengths: new ort.Tensor('int64', [filtered.length]),
      scales: new ort.Tensor('float32', [noiseScale, lengthScale, noiseW])
    };
    if (config.speaker_id_map && Object.keys(config.speaker_id_map).length) {
      feeds.sid = new ort.Tensor('int64', [0]);
    }
    return session.run(feeds);
  }).then(function (out) {
    var pcm = out.output.data;
    return {
      pcm: pcm,
      sampleRate: (config.audio && config.audio.sample_rate) || 22050
    };
  });
}

self.onmessage = function (event) {
  var msg = event.data || {};
  var id = msg.id;
  // Fila serial: uma frase por vez, na ordem pedida.
  queue = queue.then(function () {
    if (msg.type === 'init') return initVoice(msg.model, msg.config);
    if (msg.type === 'speak') return synthesize(msg.text, msg.speed);
    if (msg.type === 'release') {
      var liberar = session && session.release
        ? session.release().catch(function () {})
        : Promise.resolve();
      session = null;
      config = null;
      return liberar.then(function () { return {}; });
    }
    throw new Error('pedido desconhecido para o motor de voz');
  }).then(function (result) {
    if (msg.type === 'speak') {
      var buffer = result.pcm.buffer.slice(
        result.pcm.byteOffset, result.pcm.byteOffset + result.pcm.byteLength);
      self.postMessage(
        { id: id, ok: true, pcm: buffer, sampleRate: result.sampleRate },
        [buffer]);
    } else {
      self.postMessage({ id: id, ok: true, sampleRate: result && result.sampleRate,
        diag: result && result.diag });
    }
  }).catch(function (error) {
    self.postMessage({
      id: id, ok: false,
      error: (error && error.message) ||
        'A voz neural falhou nesta frase. Tente de novo.'
    });
  });
};
